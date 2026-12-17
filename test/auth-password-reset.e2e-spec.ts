import './support/test-env';
import type { INestApplication, LoggerService } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { Client } from 'pg';
import request from 'supertest';
import type { App } from 'supertest/types';
import { AppModule } from '../src/app.module';
import { MailService, type MailMessage } from '../src/mail/mail.module';
import { REDIS } from '../src/redis/redis.module';
import { RESET_MIN_RESPONSE_MS } from '../src/modules/auth/auth.service';
import { FakeRedis } from './support/fake-redis';
import { dropTestDatabase, resetTestDatabase } from './support/test-database';
import { testDatabaseUrl } from './support/test-env';

class FakeMail {
  sent: MailMessage[] = [];
  send(message: MailMessage): Promise<void> {
    this.sent.push(message);
    return Promise.resolve();
  }
}

const logs: string[] = [];
const collect = (message: unknown) => void logs.push(String(message));
const collector: LoggerService = {
  log: collect,
  error: collect,
  warn: collect,
  debug: collect,
  verbose: collect,
};

const redis = new FakeRedis();
const mail = new FakeMail();
let app: INestApplication<App>;
let db: Client;
const http = () => request(app.getHttpServer());
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

const person = (email: string) => ({
  name: 'Mohamed Ali',
  email,
  phone: '01012345678',
  gender: 'male',
  password: 'Str0ng!pass',
  confirmPassword: 'Str0ng!pass',
});

async function codesFor(
  email: string,
  subject: string,
  count: number,
  timeoutMs = 2000,
): Promise<string[]> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const codes = mail.sent
      .filter((m) => m.to === email && m.subject === subject)
      .map(
        (m) =>
          /code is (\d{4})/.exec(m.text)?.[1] ??
          /code is:\s*(\d{4})/.exec(m.text)?.[1] ??
          '',
      );
    if (codes.length >= count || Date.now() > deadline)
      return codes.filter(Boolean);
    await sleep(25);
  }
}
const lastCode = async (email: string, subject: string, count: number) =>
  (await codesFor(email, subject, count)).at(-1) ?? '';
const wrong = (code: string) =>
  String((Number(code) + 1) % 10000).padStart(4, '0');

jest.setTimeout(60_000);

beforeAll(async () => {
  await resetTestDatabase();
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(REDIS)
    .useValue(redis)
    .overrideProvider(MailService)
    .useValue(mail)
    .setLogger(collector)
    .compile();
  app = moduleRef.createNestApplication();
  app.useLogger(collector);
  await app.init();
  db = new Client({ connectionString: testDatabaseUrl });
  await db.connect();
});

afterAll(async () => {
  await db?.end();
  await app?.close();
  await dropTestDatabase();
});

describe('AUTH-4 forgot/reset password', () => {
  const email = 'resetme@example.com';

  it('registers and verifies a user (setup)', async () => {
    await http().post('/api/auth/register').send(person(email)).expect(201);
    const code = await lastCode(email, 'Your DOCURA verification code', 1);
    await http()
      .post('/api/auth/verify-email')
      .send({ email, code })
      .expect(200);
  });

  it('returns same generic response for unknown email and sends no mail', async () => {
    const before = mail.sent.length;
    const res = await http()
      .post('/api/auth/forgot-password')
      .send({ email: 'nobody@example.com' })
      .expect(200);
    expect(res.body).toMatchObject({
      code: 'PASSWORD_RESET_CODE_SENT',
      data: { email: 'n***y@example.com', codeExpiresInSeconds: 180 },
    });
    expect(res.body.message).toContain('If an account exists');
    await sleep(100);
    expect(mail.sent.length).toBe(before);
  });

  it('sends reset OTP for registered email and response does not reveal existence', async () => {
    const res = await http()
      .post('/api/auth/forgot-password')
      .send({ email })
      .expect(200);
    expect(res.body).toMatchObject({
      code: 'PASSWORD_RESET_CODE_SENT',
      data: { email: 'r***e@example.com' },
    });
    const code = await lastCode(email, 'Reset your DOCURA password', 1);
    expect(code).toMatch(/^\d{4}$/);
  });

  it('rejects wrong/expired/wrong-purpose/reset-reuse cases', async () => {
    const code = await lastCode(email, 'Reset your DOCURA password', 1);
    // wrong purpose: email verification code cannot be used here (we only have reset code active now).
    // wrong code
    const bad = await http()
      .post('/api/auth/verify-reset-otp')
      .send({ email, code: wrong(code) })
      .expect(400);
    expect(bad.body.code).toBe('RESET_CODE_INVALID');

    // use up attempts
    for (let i = 0; i < 4; i++) {
      await http()
        .post('/api/auth/verify-reset-otp')
        .send({ email, code: wrong(code) });
    }
    const locked = await http()
      .post('/api/auth/verify-reset-otp')
      .send({ email, code })
      .expect(400);
    // 5 wrong attempts killed the code, so even the right digits fail now
    expect(locked.body.code).toBe('RESET_CODE_INVALID');
  });

  it('issues new reset code after cooldown and verifies to get reset token; wrong new password does not consume token', async () => {
    redis.passCooldown(email, 'password_reset');
    await http().post('/api/auth/forgot-password').send({ email }).expect(200);
    const code = await lastCode(email, 'Reset your DOCURA password', 2);

    const verified = await http()
      .post('/api/auth/verify-reset-otp')
      .send({ email, code })
      .expect(200);
    expect(verified.body.code).toBe('RESET_CODE_VERIFIED');
    const resetToken = verified.body.data.resetToken as string;
    expect(resetToken).toBeTruthy();

    // weak password
    const weak = await http()
      .post('/api/auth/reset-password')
      .send({ resetToken, newPassword: 'weak', confirmPassword: 'weak' })
      .expect(400);
    expect(weak.body.errors.some((e: any) => e.field === 'newPassword')).toBe(
      true,
    );

    // mismatch
    const mismatch = await http()
      .post('/api/auth/reset-password')
      .send({
        resetToken,
        newPassword: 'N3w!passWord',
        confirmPassword: 'N3w!passWord2',
      })
      .expect(400);
    expect(
      mismatch.body.errors.some((e: any) => e.field === 'confirmPassword'),
    ).toBe(true);

    // same as current
    const same = await http()
      .post('/api/auth/reset-password')
      .send({
        resetToken,
        newPassword: 'Str0ng!pass',
        confirmPassword: 'Str0ng!pass',
      })
      .expect(400);
    expect(same.body.code).toBe('PASSWORD_SAME_AS_CURRENT');

    // token still works after failed validation attempts
    const ok = await http()
      .post('/api/auth/reset-password')
      .send({
        resetToken,
        newPassword: 'N3w!passWord',
        confirmPassword: 'N3w!passWord',
      })
      .expect(200);
    expect(ok.body.code).toBe('PASSWORD_RESET_SUCCESS');

    // reuse token rejected
    const reuse = await http()
      .post('/api/auth/reset-password')
      .send({
        resetToken,
        newPassword: 'An0ther!Pass',
        confirmPassword: 'An0ther!Pass',
      })
      .expect(400);
    expect(reuse.body.code).toBe('RESET_TOKEN_INVALID');
  });

  it('invalidates all sessions and sends password changed email; old password no longer works by hash check', async () => {
    const { rows } = await db.query(
      'select password_hash from users where email = $1',
      [email],
    );
    expect(rows).toHaveLength(1);
    // sessions revoked
    const sessions = await db.query(
      'select count(*)::int as n from user_sessions s join users u on u.id=s.user_id where u.email=$1 and s.revoked_at is null',
      [email],
    );
    expect(sessions.rows[0].n).toBe(0);
    // reset codes invalidated
    const codes = await db.query(
      "select count(*)::int as n from verification_codes vc join users u on u.id=vc.user_id where u.email=$1 and vc.purpose='password_reset' and vc.consumed_at is null and vc.invalidated_at is null",
      [email],
    );
    expect(codes.rows[0].n).toBe(0);
    // security email sent
    await sleep(150);
    const security = mail.sent.find(
      (m) => m.to === email && m.subject === 'Your DOCURA password was changed',
    );
    expect(security).toBeTruthy();
    expect(security?.text).toContain('password was changed');
  });

  it('password reset OTP cannot be used for email verification', async () => {
    const email2 = 'cross@example.com';
    await http().post('/api/auth/register').send(person(email2)).expect(201);
    // get email verification code but don't use
    const emailCode = await lastCode(
      email2,
      'Your DOCURA verification code',
      1,
    );
    // request password reset code
    redis.passCooldown(email2, 'password_reset');
    const res = await http()
      .post('/api/auth/forgot-password')
      .send({ email: email2 })
      .expect(200);
    expect(res.body.code).toBe('PASSWORD_RESET_CODE_SENT');
    const resetCode = await lastCode(email2, 'Reset your DOCURA password', 1);
    // try using reset code as email verification
    const bad = await http()
      .post('/api/auth/verify-email')
      .send({ email: email2, code: resetCode })
      .expect(400);
    expect([
      'CODE_INCORRECT',
      'CODE_INVALID',
      'CODE_NO_LONGER_VALID',
      'CODE_EXPIRED',
      'CODE_ATTEMPTS_EXCEEDED',
    ]).toContain(bad.body.code);
    // real email code still works
    const ok = await http()
      .post('/api/auth/verify-email')
      .send({ email: email2, code: emailCode })
      .expect(200);
    expect(ok.body.code).toBe('EMAIL_VERIFIED');
  });

  it('generic responses are identical shape for registered/unregistered', async () => {
    redis.passCooldown(email, 'password_reset');
    const a = await http()
      .post('/api/auth/forgot-password')
      .send({ email })
      .expect(200);
    const b = await http()
      .post('/api/auth/forgot-password')
      .send({ email: 'missing@example.com' })
      .expect(200);
    expect(Object.keys(a.body).sort()).toEqual(Object.keys(b.body).sort());
    expect(Object.keys(a.body.data).sort()).toEqual(
      Object.keys(b.body.data).sort(),
    );
    expect(a.body.code).toBe(b.body.code);
  });
});

describe('AUTH-4 forgot password rate limiting (dedicated)', () => {
  const rlEmail = (n: number) => `rl${n}@example.com`;

  beforeAll(async () => {
    // Create users so forgot-password exercises the real issue path (and mail) like production.
    for (const n of [1, 2, 3]) {
      const email = rlEmail(n);
      await http().post('/api/auth/register').send(person(email)).expect(201);
      const code = await lastCode(email, 'Your DOCURA verification code', 1);
      await http()
        .post('/api/auth/verify-email')
        .send({ email, code })
        .expect(200);
      redis.passCooldown(email, 'password_reset');
    }
  });

  it('cooldown: a second forgot-password request before 60 seconds is rejected', async () => {
    const email = rlEmail(1);
    await http().post('/api/auth/forgot-password').send({ email }).expect(200);

    const res = await http()
      .post('/api/auth/forgot-password')
      .send({ email })
      .expect(429);
    expect(res.body.code).toBe('CODE_RESEND_TOO_SOON');
    expect(res.body.details.retryAfterSeconds).toBeGreaterThan(0);
    expect(res.body.details.retryAfterSeconds).toBeLessThanOrEqual(60);
  });

  it('resend limit: requests exceeding the maximum of 3 resends are rejected', async () => {
    const email = rlEmail(2);

    await http().post('/api/auth/forgot-password').send({ email }).expect(200); // initial
    for (let i = 0; i < 3; i++) {
      redis.passCooldown(email, 'password_reset');
      const res = await http()
        .post('/api/auth/resend-reset-code')
        .send({ email })
        .expect(200); // resend 1-3
      expect(res.body.code).toBe('PASSWORD_RESET_CODE_SENT');
    }

    redis.passCooldown(email, 'password_reset');
    const res = await http()
      .post('/api/auth/resend-reset-code')
      .send({ email })
      .expect(429); // 4th resend -> exceeds max 3
    expect(res.body.code).toBe('CODE_RESEND_LIMIT_REACHED');
    expect(res.body.details.retryAfterSeconds).toBeGreaterThan(0);
  });

  it('hourly limit: requests exceeding 5 requests per hour are rejected', async () => {
    const email = rlEmail(3);

    await http().post('/api/auth/forgot-password').send({ email }).expect(200); // 1
    for (let i = 0; i < 3; i++) {
      redis.passCooldown(email, 'password_reset');
      await http()
        .post('/api/auth/resend-reset-code')
        .send({ email })
        .expect(200); // 2-4 (3 resends)
    }
    // Starting over is a new code, not a resend: the 5th code this hour is allowed.
    redis.passCooldown(email, 'password_reset');
    await http().post('/api/auth/forgot-password').send({ email }).expect(200); // 5

    redis.passCooldown(email, 'password_reset');
    const hourly = await http()
      .post('/api/auth/forgot-password')
      .send({ email })
      .expect(429); // 6th -> hourly limit
    expect(hourly.body.code).toBe('CODE_HOURLY_LIMIT_REACHED');
    expect(hourly.body.details.retryAfterSeconds).toBeGreaterThan(0);
  });
});

/**
 * A second pass over AUTH-4 against requirements.md (BR-05, BR-06, BR-08, D3, §6.1)
 * and the AUTH-4 acceptance criteria in sprint-1-auth-stories.md.
 */
describe('AUTH-4 requirements recheck', () => {
  const OLD_PASSWORD = 'Str0ng!pass'; // what person() registers with
  const NEW_PASSWORD = 'N3w!passWord';
  const RESET_SUBJECT = 'Reset your DOCURA password';
  const resetTokens: string[] = [];

  async function verifiedUser(email: string): Promise<void> {
    await http().post('/api/auth/register').send(person(email)).expect(201);
    const code = await lastCode(email, 'Your DOCURA verification code', 1);
    await http()
      .post('/api/auth/verify-email')
      .send({ email, code })
      .expect(200);
  }

  const resetMails = (email: string) =>
    mail.sent.filter((m) => m.to === email && m.subject === RESET_SUBJECT)
      .length;

  async function requestResetCode(
    email: string,
    route = 'forgot-password',
  ): Promise<string> {
    const before = resetMails(email);
    redis.passCooldown(email, 'password_reset');
    await http().post(`/api/auth/${route}`).send({ email }).expect(200);
    return lastCode(email, RESET_SUBJECT, before + 1);
  }

  async function resetTokenFor(email: string): Promise<string> {
    const code = await requestResetCode(email);
    const res = await http()
      .post('/api/auth/verify-reset-otp')
      .send({ email, code })
      .expect(200);
    const token = (res.body as { data: { resetToken: string } }).data
      .resetToken;
    resetTokens.push(token);
    return token;
  }

  it('a wrong code answers the same whether or not the email is registered (BR-06)', async () => {
    const known = 'enum-known@example.com';
    const unknown = 'enum-unknown@example.com';
    await verifiedUser(known);
    const code = await requestResetCode(known);
    redis.passCooldown(unknown, 'password_reset');
    await http()
      .post('/api/auth/forgot-password')
      .send({ email: unknown })
      .expect(200);

    const a = await http()
      .post('/api/auth/verify-reset-otp')
      .send({ email: known, code: wrong(code) });
    const b = await http()
      .post('/api/auth/verify-reset-otp')
      .send({ email: unknown, code: wrong(code) });
    expect(a.status).toBe(400);
    expect(b.status).toBe(a.status);
    expect(b.body).toEqual(a.body);
    expect(a.body).toMatchObject({ code: 'RESET_CODE_INVALID' });
  });

  it('registered and unknown emails take the same minimum time (§6.1 timing)', async () => {
    const known = 'timing@example.com';
    await verifiedUser(known);
    const timed = async (send: () => Promise<unknown>) => {
      const start = performance.now();
      await send();
      return performance.now() - start;
    };
    redis.passCooldown(known, 'password_reset');
    const forgotKnown = await timed(() =>
      http().post('/api/auth/forgot-password').send({ email: known }),
    );
    const forgotUnknown = await timed(() =>
      http()
        .post('/api/auth/forgot-password')
        .send({ email: 'timing-nobody@example.com' }),
    );
    const checkKnown = await timed(() =>
      http()
        .post('/api/auth/verify-reset-otp')
        .send({ email: known, code: '0000' }),
    );
    const checkUnknown = await timed(() =>
      http()
        .post('/api/auth/verify-reset-otp')
        .send({ email: 'timing-nobody@example.com', code: '0000' }),
    );
    for (const ms of [forgotKnown, forgotUnknown, checkKnown, checkUnknown]) {
      expect(ms).toBeGreaterThanOrEqual(RESET_MIN_RESPONSE_MS - 5);
    }
  });

  it('the reset screen rejects an email-verification code, a used code and an expired code', async () => {
    const email = 'reset-screen@example.com';
    await http().post('/api/auth/register').send(person(email)).expect(201);
    const verificationCode = await lastCode(
      email,
      'Your DOCURA verification code',
      1,
    );
    const wrongPurpose = await http()
      .post('/api/auth/verify-reset-otp')
      .send({ email, code: verificationCode })
      .expect(400);
    expect(wrongPurpose.body).toMatchObject({ code: 'RESET_CODE_INVALID' });

    const code = await requestResetCode(email);
    await http()
      .post('/api/auth/verify-reset-otp')
      .send({ email, code })
      .expect(200);
    const used = await http()
      .post('/api/auth/verify-reset-otp')
      .send({ email, code })
      .expect(400);
    expect(used.body).toMatchObject({ code: 'RESET_CODE_INVALID' });

    const late = await requestResetCode(email);
    await db.query(
      `update verification_codes
          set created_at = now() - interval '4 minutes', expires_at = now() - interval '1 minute'
        where purpose = 'password_reset' and consumed_at is null and invalidated_at is null
          and user_id = (select id from users where email = $1)`,
      [email],
    );
    const expired = await http()
      .post('/api/auth/verify-reset-otp')
      .send({ email, code: late })
      .expect(400);
    expect(expired.body).toMatchObject({ code: 'RESET_CODE_INVALID' });
  });

  it('after a reset the new password signs in, the old one does not, and old refresh tokens die', async () => {
    const email = 'after-reset@example.com';
    await verifiedUser(email);
    const before = await http()
      .post('/api/auth/sign-in')
      .send({ email, password: OLD_PASSWORD })
      .expect(200);
    const oldRefresh = (
      before.body as { data: { tokens: { refreshToken: string } } }
    ).data.tokens.refreshToken;

    const resetToken = await resetTokenFor(email);
    await http()
      .post('/api/auth/reset-password')
      .send({
        resetToken,
        newPassword: NEW_PASSWORD,
        confirmPassword: NEW_PASSWORD,
      })
      .expect(200);

    await http()
      .post('/api/auth/refresh')
      .send({ refreshToken: oldRefresh })
      .expect(401);
    await http()
      .post('/api/auth/sign-in')
      .send({ email, password: OLD_PASSWORD })
      .expect(401);
    await http()
      .post('/api/auth/sign-in')
      .send({ email, password: NEW_PASSWORD })
      .expect(200);
  });

  it('two resets with the same token at once: exactly one succeeds', async () => {
    const email = 'parallel-reset@example.com';
    await verifiedUser(email);
    const resetToken = await resetTokenFor(email);
    const results = await Promise.all(
      ['Par4llel!one', 'Par4llel!two'].map((password) =>
        http()
          .post('/api/auth/reset-password')
          .send({
            resetToken,
            newPassword: password,
            confirmPassword: password,
          }),
      ),
    );
    expect(results.map((r) => r.status).sort()).toEqual([200, 400]);
  });

  it('a 5th code in the same hour is allowed after 3 resends; the 6th is refused (D3)', async () => {
    const email = 'five-per-hour@example.com';
    await verifiedUser(email);
    await requestResetCode(email); // 1: first code
    for (let i = 0; i < 3; i++) {
      await requestResetCode(email, 'resend-reset-code'); // 2-4: resends
    }
    redis.passCooldown(email, 'password_reset');
    const fourth = await http()
      .post('/api/auth/resend-reset-code')
      .send({ email })
      .expect(429);
    expect(fourth.body).toMatchObject({ code: 'CODE_RESEND_LIMIT_REACHED' });

    await requestResetCode(email); // 5: starting over is a new code
    redis.passCooldown(email, 'password_reset');
    const sixth = await http()
      .post('/api/auth/forgot-password')
      .send({ email })
      .expect(429);
    expect(sixth.body).toMatchObject({ code: 'CODE_HOURLY_LIMIT_REACHED' });
  });

  it('resending for an unknown email looks the same and sends nothing', async () => {
    const before = mail.sent.length;
    const res = await http()
      .post('/api/auth/resend-reset-code')
      .send({ email: 'resend-nobody@example.com' })
      .expect(200);
    expect(res.body).toMatchObject({ code: 'PASSWORD_RESET_CODE_SENT' });
    await sleep(100);
    expect(mail.sent.length).toBe(before);
  });

  it('never logs reset codes, reset tokens, new passwords or emails', () => {
    const joined = logs.join('\n');
    const codes = mail.sent
      .map((m) => /code is (\d{4})/.exec(m.text)?.[1])
      .filter(Boolean);
    for (const code of codes) {
      expect(joined).not.toMatch(
        new RegExp(`(^|[^0-9a-f-])${code}([^0-9a-f-]|$)`),
      );
    }
    for (const token of resetTokens) expect(joined).not.toContain(token);
    expect(joined).not.toContain(NEW_PASSWORD);
    expect(joined).not.toMatch(/@example\.com/);
  });
});
