/**
 * Integration tests: the one-time-code and reset-token code working with a real
 * PostgreSQL database (a fresh `docura_test_integration`, with every migration).
 *
 * No HTTP, no Redis, no email: only the services, the repositories and the database.
 * These check what fakes in unit tests can't: SQL row locks, the database's
 * "one live code" rule, expiry times worked out by PostgreSQL, and cascading deletes.
 */
import { testDatabaseUrl } from '../support/test-env';
import { ConfigModule } from '@nestjs/config';
import { Test, type TestingModule } from '@nestjs/testing';
import { createHash } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { Client } from 'pg';
import {
  type Database,
  DatabaseModule,
  DRIZZLE,
  type Transaction,
} from '../../src/database/database.module';
import type { CodePurpose } from '../../src/database/schema';
import {
  PasswordResetAuthorizationsRepository,
  RESET_TOKEN_TTL_SECONDS,
} from '../../src/modules/auth/repositories/password-reset-authorizations.repository';
import { VerificationCodesRepository } from '../../src/modules/auth/repositories/verification-codes.repository';
import {
  CODE_TTL_SECONDS,
  MAX_FAILED_ATTEMPTS,
  VerificationCodesService,
} from '../../src/modules/auth/verification-codes.service';
import { dropTestDatabase, resetTestDatabase } from '../support/test-database';

let moduleRef: TestingModule;
let db: Database; // what the app uses
let raw: Client; // plain SQL, to look at the rows the app wrote
let codes: VerificationCodesService;
let resets: PasswordResetAuthorizationsRepository;

beforeAll(async () => {
  await resetTestDatabase();
  moduleRef = await Test.createTestingModule({
    imports: [
      ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true }),
      DatabaseModule,
    ],
    providers: [
      VerificationCodesService,
      VerificationCodesRepository,
      PasswordResetAuthorizationsRepository,
    ],
  }).compile();
  db = moduleRef.get<Database>(DRIZZLE);
  codes = moduleRef.get(VerificationCodesService);
  resets = moduleRef.get(PasswordResetAuthorizationsRepository);
  raw = new Client({ connectionString: testDatabaseUrl });
  await raw.connect();
}, 60_000);

afterAll(async () => {
  await raw?.end();
  await moduleRef?.close(); // closes the app's connection pool
  await dropTestDatabase();
});

let users = 0;
async function newUser(): Promise<string> {
  users += 1;
  const { rows } = await raw.query<{ id: string }>(
    `insert into users (name, email, phone, gender, password_hash)
     values ($1, $2, '01012345678', 'female', 'not-a-real-hash')
     returning id`,
    [`Test User ${users}`, `user${users}@example.com`],
  );
  return rows[0].id;
}

const RESET: CodePurpose = 'password_reset';
const EMAIL: CodePurpose = 'email_verification';

const issue = (userId: string, purpose: CodePurpose = RESET) =>
  db.transaction((tx) => codes.issue(tx, userId, purpose));

const check = (userId: string, code: string, purpose: CodePurpose = RESET) =>
  db.transaction((tx) => codes.consume(tx, userId, purpose, code));

/** Any 4 digits other than `code`. */
const wrong = (code: string) =>
  String((Number(code) + 1) % 10_000).padStart(4, '0');

/** Moves a row's times into the past, as if it had expired a minute ago. */
async function expire(table: string, id: string): Promise<void> {
  await raw.query(
    `update ${table}
        set created_at = now() - interval '20 minutes',
            expires_at = now() - interval '1 minute'
      where id = $1`,
    [id],
  );
}

/** The PostgreSQL error code, whether or not Drizzle wrapped the error. */
function pgCode(error: unknown): string | undefined {
  const e = error as { code?: string; cause?: { code?: string } };
  return e.cause?.code ?? e.code;
}

async function someoneIsWaitingOnALock(): Promise<boolean> {
  const { rows } = await raw.query<{ n: number }>(
    `select count(*)::int as n from pg_stat_activity
      where datname = current_database() and wait_event_type = 'Lock'`,
  );
  return rows[0].n > 0;
}

/**
 * Makes two requests truly overlap, which timing alone doesn't guarantee (a fast
 * first transaction can finish before the second one starts):
 *  1. `first` does its work in a transaction that is then kept open (not committed);
 *  2. `second` starts and runs until it finishes or waits for `first`'s lock;
 *  3. only then does `first` commit.
 */
async function overlap<A, B>(
  first: (tx: Transaction) => Promise<A>,
  second: () => Promise<B>,
): Promise<[A, B]> {
  let commitFirst!: () => void;
  const held = new Promise<void>((resolve) => (commitFirst = resolve));
  let firstIsDone!: () => void;
  const firstDidItsWork = new Promise<void>((r) => (firstIsDone = r));

  const a = db.transaction(async (tx) => {
    const result = await first(tx);
    firstIsDone();
    await held;
    return result;
  });
  await Promise.race([firstDidItsWork, a]);

  let secondFinished = false;
  const b = second().finally(() => (secondFinished = true));
  for (let i = 0; !secondFinished && !(await someoneIsWaitingOnALock()); i++) {
    if (i > 500)
      throw new Error('the second request neither finished nor waited');
    await sleep(10);
  }
  commitFirst();
  return Promise.all([a, b]);
}

describe('Verification codes with PostgreSQL', () => {
  it('stores only a hash of the code, and the database sets a 3-minute expiry', async () => {
    const userId = await newUser();
    const issued = await issue(userId);

    const { rows } = await raw.query<{
      code_hash: string;
      expires_at: Date;
      ttl: number;
    }>(
      `select code_hash, expires_at,
              extract(epoch from expires_at - created_at)::int as ttl
         from verification_codes where id = $1`,
      [issued.codeId],
    );
    expect(issued.code).toMatch(/^\d{4}$/);
    expect(rows[0].code_hash).toMatch(/^[0-9a-f]{64}$/); // HMAC-SHA256, never the digits
    expect(rows[0].ttl).toBe(CODE_TTL_SECONDS);
    expect(rows[0].expires_at.getTime()).toBe(issued.expiresAt.getTime());
  });

  it('a new code replaces the old one but leaves codes for other purposes alone', async () => {
    const userId = await newUser();
    const emailCode = await issue(userId, EMAIL);
    const first = await issue(userId);
    const second = await issue(userId);

    const { rows } = await raw.query<{
      id: string;
      live: boolean;
    }>(
      `select id, (consumed_at is null and invalidated_at is null) as live
         from verification_codes where user_id = $1`,
      [userId],
    );
    const live = Object.fromEntries(rows.map((r) => [r.id, r.live]));
    expect(live[first.codeId]).toBe(false);
    expect(live[second.codeId]).toBe(true);
    expect(live[emailCode.codeId]).toBe(true);
  });

  it('the database itself refuses a second live code for the same purpose', async () => {
    const userId = await newUser();
    await issue(userId);

    await expect(
      raw.query(
        `insert into verification_codes (user_id, purpose, code_hash, expires_at)
         values ($1, 'password_reset', 'x', now() + interval '3 minutes')`,
        [userId],
      ),
    ).rejects.toMatchObject({
      code: '23505', // unique_violation
      constraint: 'verification_codes_one_live',
    });
  });

  it('a right code works once', async () => {
    const userId = await newUser();
    const { code, codeId } = await issue(userId);

    expect(await check(userId, code)).toEqual({ ok: true });
    expect(await check(userId, code)).toEqual({
      ok: false,
      reason: 'NO_ACTIVE_CODE',
    });

    const { rows } = await raw.query<{ used: boolean }>(
      `select (consumed_at is not null and verified_at is not null) as used
         from verification_codes where id = $1`,
      [codeId],
    );
    expect(rows[0].used).toBe(true);
  });

  it('a code only works for its own purpose', async () => {
    const userId = await newUser();
    const { code } = await issue(userId, RESET);

    expect(await check(userId, code, EMAIL)).toEqual({
      ok: false,
      reason: 'NO_ACTIVE_CODE',
    });
    expect(await check(userId, code, RESET)).toEqual({ ok: true });
  });

  it('an expired code is refused, even with the right digits', async () => {
    const userId = await newUser();
    const { code, codeId } = await issue(userId);
    await expire('verification_codes', codeId);

    expect(await check(userId, code)).toEqual({
      ok: false,
      reason: 'EXPIRED',
    });
  });

  it(`after ${MAX_FAILED_ATTEMPTS} wrong attempts the code is dead, even with the right digits`, async () => {
    const userId = await newUser();
    const { code, codeId } = await issue(userId);

    for (let left = MAX_FAILED_ATTEMPTS - 1; left > 0; left--) {
      expect(await check(userId, wrong(code))).toEqual({
        ok: false,
        reason: 'WRONG_CODE',
        attemptsLeft: left,
      });
    }
    expect(await check(userId, wrong(code))).toEqual({
      ok: false,
      reason: 'TOO_MANY_ATTEMPTS',
    });
    expect(await check(userId, code)).toEqual({
      ok: false,
      reason: 'NO_ACTIVE_CODE',
    });

    const { rows } = await raw.query<{ failed: number; dead: boolean }>(
      `select failed_attempts as failed, invalidated_at is not null as dead
         from verification_codes where id = $1`,
      [codeId],
    );
    expect(rows[0]).toEqual({ failed: MAX_FAILED_ATTEMPTS, dead: true });
  });

  it('a second check of the same code waits for the first, then finds it used', async () => {
    const userId = await newUser();
    const { code } = await issue(userId);

    // Without the row lock (SELECT ... FOR UPDATE), the second check would read the
    // code as still unused and the same code would work twice.
    const [first, second] = await overlap(
      (tx) => codes.consume(tx, userId, RESET, code),
      () => check(userId, code),
    );
    expect(first).toEqual({ ok: true });
    expect(second).toEqual({ ok: false, reason: 'NO_ACTIVE_CODE' });
  });

  it('two new codes at the same moment: the database refuses the second live one', async () => {
    const userId = await newUser();

    // The service locks the user row first, so this can't happen through it; this
    // checks that the database's unique rule backs that up.
    const [first, second] = await overlap(
      (tx) => codes.issue(tx, userId, RESET),
      () =>
        issue(userId).then(
          () => 'issued',
          (error: unknown) => pgCode(error),
        ),
    );
    expect(first.code).toMatch(/^\d{4}$/);
    expect(second).toBe('23505'); // unique_violation on verification_codes_one_live
    const { rows } = await raw.query<{ n: number }>(
      `select count(*)::int as n from verification_codes
        where user_id = $1 and consumed_at is null and invalidated_at is null`,
      [userId],
    );
    expect(rows[0].n).toBe(1);
  });
});

describe('Password reset tokens with PostgreSQL', () => {
  const create = (userId: string) =>
    db.transaction((tx) => resets.create(tx, userId));

  const findActive = (token: string) =>
    db.transaction((tx) => resets.findActiveForUpdate(tx, token));

  /** What reset-password does with the token: find it locked, then use it up. */
  const use = (token: string) =>
    db.transaction(async (tx) => {
      const found = await resets.findActiveForUpdate(tx, token);
      return found ? resets.consume(tx, found.id) : false;
    });

  it('stores only a SHA-256 hash of the token, valid for 10 minutes', async () => {
    const userId = await newUser();
    const { token, expiresAt } = await create(userId);

    const { rows } = await raw.query<{
      token_hash: string;
      expires_at: Date;
      ttl: number;
    }>(
      `select token_hash, expires_at,
              extract(epoch from expires_at - created_at)::int as ttl
         from password_reset_authorizations where user_id = $1`,
      [userId],
    );
    expect(token).toMatch(/^[\w-]{43}$/); // 32 random bytes, base64url
    expect(rows).toHaveLength(1);
    expect(rows[0].token_hash).toBe(
      createHash('sha256').update(token).digest('hex'),
    );
    expect(rows[0].token_hash).not.toContain(token);
    expect(rows[0].ttl).toBe(RESET_TOKEN_TTL_SECONDS);
    expect(rows[0].expires_at.getTime()).toBe(expiresAt.getTime());
  });

  it("a new token cancels the user's earlier ones but not other users' tokens", async () => {
    const alice = await newUser();
    const bob = await newUser();
    const aliceOld = await create(alice);
    const bobToken = await create(bob);
    const aliceNew = await create(alice);

    expect(await findActive(aliceOld.token)).toBeUndefined();
    expect(await findActive(aliceNew.token)).toMatchObject({ userId: alice });
    expect(await findActive(bobToken.token)).toMatchObject({ userId: bob });
  });

  it('a token works once', async () => {
    const userId = await newUser();
    const { token } = await create(userId);

    expect(await use(token)).toBe(true);
    expect(await use(token)).toBe(false);
    expect(await findActive(token)).toBeUndefined();
  });

  it('an expired token is not found and cannot be used', async () => {
    const userId = await newUser();
    const { token } = await create(userId);
    const { rows } = await raw.query<{ id: string }>(
      'select id from password_reset_authorizations where user_id = $1',
      [userId],
    );
    await expire('password_reset_authorizations', rows[0].id);

    expect(await findActive(token)).toBeUndefined();
    expect(await db.transaction((tx) => resets.consume(tx, rows[0].id))).toBe(
      false,
    );
  });

  it('a second use of the same token waits for the first, then finds it used', async () => {
    const userId = await newUser();
    const { token } = await create(userId);

    // reset-password changes the password before it marks the token used, so the
    // lookup itself must wait; otherwise two requests could both change the password.
    const [first, second] = await overlap(
      async (tx) => {
        const found = await resets.findActiveForUpdate(tx, token);
        return found ? resets.consume(tx, found.id) : false;
      },
      () => findActive(token),
    );
    expect(first).toBe(true);
    expect(second).toBeUndefined();
  });

  it('deleting a user deletes their codes and reset tokens', async () => {
    const userId = await newUser();
    await issue(userId);
    await create(userId);

    await raw.query('delete from users where id = $1', [userId]);
    const { rows } = await raw.query<{ codes: number; tokens: number }>(
      `select
         (select count(*)::int from verification_codes where user_id = $1) as codes,
         (select count(*)::int from password_reset_authorizations where user_id = $1) as tokens`,
      [userId],
    );
    expect(rows[0]).toEqual({ codes: 0, tokens: 0 });
  });
});
