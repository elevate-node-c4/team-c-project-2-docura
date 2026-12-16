import './support/test-env';
import { randomUUID } from 'node:crypto';
import { Controller, Get } from '@nestjs/common';
import type {
  ExecutionContext,
  INestApplication,
  LoggerService,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import { Client } from 'pg';
import request from 'supertest';
import type { App } from 'supertest/types';
import { AppModule } from '../src/app.module';
import { type Database, DRIZZLE } from '../src/database/database.module';
import {
  appointments,
  clinics,
  doctorClinics,
  doctorFavorites,
  doctors,
  medicalArticles,
  notifications,
  specialties,
  users,
} from '../src/database/schema';
import { createEvent, EventBus } from '../src/common/events/event-bus';
import { SessionsService } from '../src/modules/auth/sessions.service';
import { eq } from 'drizzle-orm';
import { MailService, type MailMessage } from '../src/mail/mail.module';
import {
  AccessTokenGuard,
  EmailVerifiedGuard,
  GuestAllowed,
} from '../src/modules/auth/auth.guards';
import { GuestAiQuotaService } from '../src/modules/auth/guest-ai-quota.service';
import { GuestHistoryService } from '../src/modules/auth/guest-history.service';
import { GuestPromotionService } from '../src/modules/auth/guest-promotion.service';
import { GuestSessionsService } from '../src/modules/auth/guest-sessions.service';
import { VerificationCodesService } from '../src/modules/auth/verification-codes.service';
import { REDIS } from '../src/redis/redis.module';
import { FakeRedis } from './support/fake-redis';
import { dropTestDatabase, resetTestDatabase } from './support/test-database';
import { testDatabaseUrl } from './support/test-env';

class FakeMail {
  sent: MailMessage[] = [];
  failNext = 0;
  async send(message: MailMessage): Promise<void> {
    if (this.failNext > 0) {
      this.failNext--;
      throw new Error('SMTP server unavailable');
    }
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

async function codesFor(
  email: string,
  count: number,
  timeoutMs = 2_000,
): Promise<string[]> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const codes = mail.sent
      .filter((m) => m.to === email)
      .map((m) => /code is (\d{4})/.exec(m.text)?.[1] ?? '');
    if (codes.length >= count || Date.now() > deadline) return codes;
    await sleep(25);
  }
}
const lastCode = async (email: string, count: number) =>
  (await codesFor(email, count)).at(-1) ?? '';
const wrong = (code: string) =>
  String((Number(code) + 1) % 10_000).padStart(4, '0');

const person = (email: string, extra: Record<string, unknown> = {}) => ({
  name: 'Mohamed Ali',
  email,
  phone: '01012345678',
  gender: 'male',
  password: 'Str0ng!pass',
  confirmPassword: 'Str0ng!pass',
  ...extra,
});

jest.setTimeout(60_000);

@Controller('auth-test')
class AccessProbeController {
  @Get('default')
  privateRoute() {
    return { allowed: true };
  }

  @Get('discovery')
  @GuestAllowed()
  publicDiscovery() {
    return { allowed: true };
  }
}

beforeAll(async () => {
  await resetTestDatabase();
  const moduleRef = await Test.createTestingModule({
    imports: [AppModule],
    controllers: [AccessProbeController],
  })
    .overrideProvider(REDIS)
    .useValue(redis)
    .overrideProvider(MailService)
    .useValue(mail)
    .setLogger(collector)
    .compile();
  app = moduleRef.createNestApplication();
  app.useLogger(collector);
  await app.init();
  await app.get(GuestPromotionService).onModuleDestroy(); // advance the worker explicitly
  db = new Client({ connectionString: testDatabaseUrl });
  await db.connect();
});

afterAll(async () => {
  await db?.end();
  await app?.close();
  await dropTestDatabase();
});

describe('AUTH-2 registration and email verification', () => {
  it('rejects bad input with field errors (weak password, mismatch, phone, unknown field)', async () => {
    const res = await http()
      .post('/api/auth/register')
      .send(
        person('bad@example.com', {
          password: 'abcdefgh',
          confirmPassword: 'xyz',
          phone: '123',
          extra: 1,
        }),
      )
      .expect(400);
    const byField = Object.fromEntries(
      (res.body.errors as { field: string; message: string }[]).map((e) => [
        e.field,
        e.message,
      ]),
    );
    expect(byField.password).toBe(
      'Password is too weak. Please use at least 8 characters, including a mix of letters, numbers, and symbols.',
    );
    expect(byField.confirmPassword).toBe('Passwords do not match');
    expect(byField.phone).toBe('Please enter a valid Egyptian mobile number');
    expect(byField.extra).toBe('This field is not allowed');
  });

  it('creates an unverified account, emails a 4-digit code and responds with the tokens only', async () => {
    const res = await http()
      .post('/api/auth/register')
      .send(person('Mohamed@Example.com'))
      .expect(201);
    expect(res.body).toEqual({
      accessToken: expect.any(String),
      accessTokenExpiresIn: 900,
      refreshToken: expect.any(String),
      refreshTokenExpiresAt: expect.any(String),
    });

    const code = await lastCode('mohamed@example.com', 1);
    expect(code).toMatch(/^\d{4}$/); // the email was sent

    const { accessToken, refreshToken } = res.body as {
      accessToken: string;
      refreshToken: string;
    };
    const claims = app.get(JwtService).verify<{
      sub: string;
      sid: string;
      emailVerified: boolean;
    }>(accessToken);
    expect(claims).toMatchObject({ emailVerified: false });

    const { rows } = await db.query(
      `select u.id, u.email_verified_at, u.password_hash, s.id sid, s.revoked_at, rt.token_hash
         from users u
         join user_sessions s on s.user_id = u.id
         join refresh_tokens rt on rt.session_id = s.id
        where u.email = 'mohamed@example.com'`,
    );
    expect(rows).toHaveLength(1);
    expect(claims).toMatchObject({ sub: rows[0].id, sid: rows[0].sid });
    expect(rows[0].email_verified_at).toBeNull();
    expect(rows[0].password_hash).not.toContain('Str0ng');
    expect(rows[0].revoked_at).toBeNull();
    expect(rows[0].token_hash).not.toBe(refreshToken); // only the hash is stored
  });

  it('refuses a resend within 60 seconds with a wait message', async () => {
    const res = await http()
      .post('/api/auth/resend-verification-code')
      .send({ email: 'mohamed@example.com' })
      .expect(429);
    expect(res.body.code).toBe('CODE_RESEND_TOO_SOON');
    expect(res.body.details.retryAfterSeconds).toBeGreaterThan(55);
    expect(res.body.message).toMatch(
      /^Please wait \d+ seconds before requesting a new code\.$/,
    );
  });

  it('counts wrong codes and kills the code after 5 wrong attempts, even for the right digits', async () => {
    const code = await lastCode('mohamed@example.com', 1);
    for (let i = 1; i <= 4; i++) {
      const res = await http()
        .post('/api/auth/verify-email')
        .send({ email: 'mohamed@example.com', code: wrong(code) })
        .expect(400);
      expect(res.body).toMatchObject({
        code: 'CODE_INCORRECT',
        details: { attemptsLeft: 5 - i },
      });
    }
    const fifth = await http()
      .post('/api/auth/verify-email')
      .send({ email: 'mohamed@example.com', code: wrong(code) })
      .expect(400);
    expect(fifth.body.code).toBe('CODE_ATTEMPTS_EXCEEDED');
    const right = await http()
      .post('/api/auth/verify-email')
      .send({ email: 'mohamed@example.com', code })
      .expect(400);
    expect(right.body).toMatchObject({
      code: 'CODE_INVALID',
      details: { requestNewCode: true },
    });
  });

  it('resend issues a new code and the old one stops working', async () => {
    redis.passCooldown('mohamed@example.com');
    await http()
      .post('/api/auth/resend-verification-code')
      .send({ email: 'MOHAMED@example.com' })
      .expect(200);
    const [first, second] = await codesFor('mohamed@example.com', 2);
    expect(second).toBeDefined();
    if (first !== second) {
      const old = await http()
        .post('/api/auth/verify-email')
        .send({ email: 'mohamed@example.com', code: first })
        .expect(400);
      expect(old.body.code).toBe('CODE_INCORRECT');
    }
  });

  it('verifies with the right code, signs the user in and stores only hashed tokens', async () => {
    const code = await lastCode('mohamed@example.com', 2);
    const res = await http()
      .post('/api/auth/verify-email')
      .send({ email: 'mohamed@example.com', code })
      .expect(200);
    expect(res.body.code).toBe('EMAIL_VERIFIED');
    expect(res.body.data.user).toMatchObject({
      email: 'mohamed@example.com',
      emailVerified: true,
      gender: 'male',
    });
    expect(res.body.data.user.passwordHash).toBeUndefined();
    const { accessToken, refreshToken } = res.body.data.tokens as {
      accessToken: string;
      refreshToken: string;
    };
    const claims = app.get(JwtService).verify<{
      sub: string;
      sid: string;
      emailVerified: boolean;
    }>(accessToken);
    expect(claims).toMatchObject({
      sub: res.body.data.user.id,
      emailVerified: true,
    });

    // A new session for the verified user (the registration one stays as it was).
    const { rows } = await db.query(
      `select u.email_verified_at, rt.token_hash from users u
         join user_sessions s on s.user_id = u.id
         join refresh_tokens rt on rt.session_id = s.id
        where u.id = $1 and s.id = $2`,
      [res.body.data.user.id, claims.sid],
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].email_verified_at).not.toBeNull();
    expect(rows[0].token_hash).not.toBe(refreshToken);

    const again = await http()
      .post('/api/auth/verify-email')
      .send({ email: 'mohamed@example.com', code })
      .expect(409);
    expect(again.body.code).toBe('EMAIL_ALREADY_VERIFIED');
  });

  it('rejects a registered email regardless of letter case, on the email field', async () => {
    const res = await http()
      .post('/api/auth/register')
      .send(person('MOHAMED@EXAMPLE.COM'))
      .expect(409);
    expect(res.body).toMatchObject({
      code: 'EMAIL_ALREADY_REGISTERED',
      message: 'This email is already registered',
      errors: [
        {
          field: 'email',
          message: 'This email is already registered',
          code: 'EMAIL_ALREADY_REGISTERED',
        },
      ],
    });
  });

  it('rejects an expired code and asks for a new one', async () => {
    await http()
      .post('/api/auth/register')
      .send(person('late@example.com'))
      .expect(201);
    const code = await lastCode('late@example.com', 1);
    await db.query(
      `update verification_codes
          set created_at = now() - interval '4 minutes', expires_at = now() - interval '1 minute'
        where user_id = (select id from users where email = 'late@example.com')`,
    );
    const res = await http()
      .post('/api/auth/verify-email')
      .send({ email: 'late@example.com', code })
      .expect(400);
    expect(res.body).toMatchObject({
      code: 'CODE_EXPIRED',
      details: { requestNewCode: true },
    });
  });

  it('a password-reset code cannot verify an email', async () => {
    await http()
      .post('/api/auth/register')
      .send(person('reset@example.com'))
      .expect(201);
    const emailCode = await lastCode('reset@example.com', 1);
    const codes = app.get(VerificationCodesService);
    const drizzleDb = app.get<Database>(DRIZZLE);
    const { rows } = await db.query<{ id: string }>(
      "select id from users where email = 'reset@example.com'",
    );
    let resetCode = '';
    do {
      resetCode = (
        await drizzleDb.transaction((tx) =>
          codes.issue(tx, rows[0].id, 'password_reset'),
        )
      ).code;
    } while (resetCode === emailCode);
    const res = await http()
      .post('/api/auth/verify-email')
      .send({ email: 'reset@example.com', code: resetCode })
      .expect(400);
    expect(res.body.code).toBe('CODE_INCORRECT');
    const ok = await http()
      .post('/api/auth/verify-email')
      .send({ email: 'reset@example.com', code: emailCode })
      .expect(200);
    expect(ok.body.code).toBe('EMAIL_VERIFIED');
  });

  it('an abandoned registration can register again: same account, new details, fresh code, old sessions ended', async () => {
    const first = await http()
      .post('/api/auth/register')
      .send(person('again@example.com', { name: 'First Try' }))
      .expect(201);
    const oldCode = await lastCode('again@example.com', 1);
    redis.passCooldown('again@example.com');
    const second = await http()
      .post('/api/auth/register')
      .send(
        person('Again@Example.com', {
          name: 'Second Try',
          phone: '+20 111 222 3333',
        }),
      )
      .expect(201);
    const { rows } = await db.query(
      "select id, name, phone from users where email = 'again@example.com'",
    );
    expect(rows).toEqual([
      { id: expect.any(String), name: 'Second Try', phone: '01112223333' },
    ]);
    // Whoever registered first loses their session; only the new one is active.
    const jwt = app.get(JwtService);
    const sidOf = (res: request.Response) =>
      jwt.verify<{ sid: string }>(
        (res.body as { accessToken: string }).accessToken,
      ).sid;
    const sessions = await db.query<{ id: string; revoked: boolean }>(
      'select id, revoked_at is not null as revoked from user_sessions where user_id = $1',
      [rows[0].id],
    );
    expect(
      Object.fromEntries(sessions.rows.map((s) => [s.id, s.revoked])),
    ).toEqual({ [sidOf(first)]: true, [sidOf(second)]: false });
    const newCode = await lastCode('again@example.com', 2);
    if (newCode !== oldCode) {
      const old = await http()
        .post('/api/auth/verify-email')
        .send({ email: 'again@example.com', code: oldCode })
        .expect(400);
      expect(old.body.code).toBe('CODE_INCORRECT');
    }
    await http()
      .post('/api/auth/verify-email')
      .send({ email: 'again@example.com', code: newCode })
      .expect(200);
  });

  it('limits resends: 3 per code, then 5 codes per hour', async () => {
    const email = 'limits@example.com';
    await http().post('/api/auth/register').send(person(email)).expect(201);
    for (let i = 0; i < 3; i++) {
      redis.passCooldown(email);
      await http()
        .post('/api/auth/resend-verification-code')
        .send({ email })
        .expect(200); // codes 2-4
    }
    redis.passCooldown(email);
    const fourth = await http()
      .post('/api/auth/resend-verification-code')
      .send({ email })
      .expect(429);
    expect(fourth.body.code).toBe('CODE_RESEND_LIMIT_REACHED');
    expect(fourth.body.message).toMatch(/try again in \d+ minute\(s\)\.$/);

    redis.passCooldown(email);
    await http().post('/api/auth/register').send(person(email)).expect(201);
    redis.passCooldown(email);
    const hourly = await http()
      .post('/api/auth/resend-verification-code')
      .send({ email })
      .expect(429);
    expect(hourly.body.code).toBe('CODE_HOURLY_LIMIT_REACHED');
    redis.passCooldown(email);
    const reRegister = await http()
      .post('/api/auth/register')
      .send(person(email))
      .expect(429);
    expect(reRegister.body.code).toBe('CODE_HOURLY_LIMIT_REACHED');
    expect(await codesFor(email, 5)).toHaveLength(5);
  });

  it('resend for an unknown email looks the same but sends nothing', async () => {
    const res = await http()
      .post('/api/auth/resend-verification-code')
      .send({ email: 'nobody@example.com' })
      .expect(200);
    expect(res.body).toMatchObject({
      code: 'VERIFICATION_CODE_SENT',
      data: { email: 'n***y@example.com' },
    });
    await sleep(100);
    expect(mail.sent.filter((m) => m.to === 'nobody@example.com')).toHaveLength(
      0,
    );
  });

  it('registration succeeds even when the email provider fails; delivery is retried', async () => {
    mail.failNext = 1;
    const started = Date.now();
    await http()
      .post('/api/auth/register')
      .send(person('retry@example.com'))
      .expect(201);
    expect(Date.now() - started).toBeLessThan(2_000);
    expect(await codesFor('retry@example.com', 1, 5_000)).toHaveLength(1);
    expect(
      logs.some(
        (l) =>
          l.includes('VerificationEmailConsumer') &&
          l.includes('attempt 1/4 failed'),
      ),
    ).toBe(true);
  }, 10_000);

  it('two parallel right answers: only one verifies', async () => {
    await http()
      .post('/api/auth/register')
      .send(person('race@example.com'))
      .expect(201);
    const code = await lastCode('race@example.com', 1);
    const results = await Promise.all(
      [1, 2].map(() =>
        http()
          .post('/api/auth/verify-email')
          .send({ email: 'race@example.com', code }),
      ),
    );
    const statuses = results.map((r) => r.status).sort();
    expect(statuses[0]).toBe(200);
    expect([400, 409]).toContain(statuses[1]);
    const { rows } = await db.query<{ n: number }>(
      "select count(*)::int n from user_sessions where user_id = (select id from users where email = 'race@example.com')",
    );
    expect(rows[0].n).toBe(2); // one from registering + one from the single verify that won
  });

  it('fails closed with 503 when Redis is down (no account, no code)', async () => {
    redis.failing = true;
    try {
      const res = await http()
        .post('/api/auth/register')
        .send(person('down@example.com'))
        .expect(503);
      expect(res.body.code).toBe('SERVICE_TEMPORARILY_UNAVAILABLE');
    } finally {
      redis.failing = false;
    }
    const { rows } = await db.query<{ n: number }>(
      "select count(*)::int n from users where email = 'down@example.com'",
    );
    expect(rows[0].n).toBe(0);
  });

  it('tags every event of a request with its correlation id', async () => {
    const res = await http()
      .post('/api/auth/register')
      .set('X-Correlation-Id', 'e2e-correlation-check')
      .send(person('traced@example.com'))
      .expect(201);
    expect(res.headers['x-correlation-id']).toBe('e2e-correlation-check');
    await codesFor('traced@example.com', 1);
    const tagged = logs.filter((l) =>
      l.includes('correlationId=e2e-correlation-check'),
    );
    expect(tagged.some((l) => l.startsWith('user.registered published'))).toBe(
      true,
    );
    expect(
      tagged.some((l) =>
        l.startsWith(
          'auth.verification_code_issued -> VerificationEmailConsumer',
        ),
      ),
    ).toBe(true);

    const unsafe = await http()
      .post('/api/auth/resend-verification-code')
      .set('X-Correlation-Id', 'not safe: spaces & symbols')
      .send({ email: 'nobody@example.com' });
    expect(unsafe.headers['x-correlation-id']).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-/,
    );
  });

  it('EmailVerifiedGuard blocks the registration token with EMAIL_NOT_VERIFIED', async () => {
    const access = app.get(AccessTokenGuard, { strict: false });
    const verified = new EmailVerifiedGuard();
    const contextFor = (req: Record<string, unknown>) =>
      ({
        switchToHttp: () => ({ getRequest: () => req }),
      }) as unknown as ExecutionContext;

    const registered = await http()
      .post('/api/auth/register')
      .send(person('guarded@example.com'))
      .expect(201);
    const unverifiedReq: Record<string, unknown> = {
      headers: {
        authorization: `Bearer ${(registered.body as { accessToken: string }).accessToken}`,
      },
    };
    await expect(access.canActivate(contextFor(unverifiedReq))).resolves.toBe(
      true,
    );
    expect(unverifiedReq.user).toMatchObject({ emailVerified: false });
    let blocked: unknown;
    try {
      verified.canActivate(contextFor(unverifiedReq));
    } catch (error) {
      blocked = error;
    }
    expect(blocked).toMatchObject({
      response: { statusCode: 403, code: 'EMAIL_NOT_VERIFIED' },
    });

    const result = await http()
      .post('/api/auth/verify-email')
      .send({
        email: 'guarded@example.com',
        code: await lastCode('guarded@example.com', 1),
      })
      .expect(200);
    const verifiedReq: Record<string, unknown> = {
      headers: {
        authorization: `Bearer ${result.body.data.tokens.accessToken}`,
      },
    };
    await access.canActivate(contextFor(verifiedReq));
    expect(verified.canActivate(contextFor(verifiedReq))).toBe(true);

    await expect(
      access.canActivate(
        contextFor({ headers: { authorization: 'Bearer nope' } }),
      ),
    ).rejects.toMatchObject({
      response: { statusCode: 401, code: 'UNAUTHENTICATED' },
    });
  });

  it('never logs codes, emails or tokens', () => {
    const allCodes = mail.sent.map((m) => /code is (\d{4})/.exec(m.text)?.[1]);
    const joined = logs.join('\n');
    for (const code of allCodes) {
      expect(joined).not.toMatch(
        new RegExp(`(^|[^0-9a-f-])${code}([^0-9a-f-]|$)`),
      );
    }
    expect(joined).not.toMatch(/@example\.com/);
    expect(joined).not.toMatch(/eyJ[\w-]{10,}\.[\w-]+\./); // no JWT access tokens
    expect(joined).toContain(
      'auth.verification_code_issued published (eventId=',
    );
  });
});

describe('AUTH-1 and AUTH-5 guest access and promotion', () => {
  it('allows opted-in discovery and denies guests on routes protected by default', async () => {
    const guest = await http().post('/api/auth/guest').expect(201);
    await http().get('/auth-test/discovery').expect(200);
    await http()
      .get('/auth-test/discovery')
      .set('x-guest-token', guest.body.guestToken)
      .expect(200);
    const restricted = await http()
      .get('/auth-test/default')
      .set('x-guest-token', guest.body.guestToken)
      .expect(401);
    expect(restricted.body).toMatchObject({
      code: 'UNAUTHENTICATED',
      details: { actions: ['SIGN_IN', 'SIGN_UP'] },
    });
    await http().get('/api/auth/guest/history').expect(401);
  });

  it('transfers guest history once after verification and hands back the exact booking choice', async () => {
    const { guestToken } = (await http().post('/api/auth/guest').expect(201))
      .body;
    const guest = await app.get(GuestSessionsService).authenticate(guestToken);
    const history = app.get(GuestHistoryService);
    const historyOwner = { guestId: guest.id };
    await history.rememberSearch(historyOwner, '  Heart   doctor ');
    await history.rememberSearch(historyOwner, 'HEART doctor');
    const conversation = await history.openConversation(historyOwner);
    const messages = [
      {
        role: 'user' as const,
        content: 'How do I prepare for a general checkup?',
      },
    ];
    await history.appendMessages(historyOwner, conversation, messages);

    const intent = {
      doctorId: randomUUID(),
      clinicId: randomUUID(),
      startsAt: new Date(Date.now() + 86_400_000).toISOString(),
    };
    await http()
      .put('/api/auth/guest/booking-intent')
      .set('x-guest-token', guestToken)
      .send(intent)
      .expect(200);

    const email = 'guest-promotion@example.com';
    await http().post('/api/auth/register').send(person(email)).expect(201);
    const response = await http()
      .post('/api/auth/verify-email')
      .set('x-guest-token', guestToken)
      .send({ email, code: await lastCode(email, 1) })
      .expect(200);
    const { tokens, bookingResume } = response.body.data;
    const authorization = `Bearer ${tokens.accessToken}`;
    expect(bookingResume).toEqual({
      intent,
      status: 'AVAILABILITY_CHECK_REQUIRED',
    });

    const promotion = app.get(GuestPromotionService);
    await promotion.processNext();
    await http()
      .post('/api/auth/guest/claim')
      .set('authorization', authorization)
      .set('x-guest-token', guestToken)
      .expect(200, { bookingResume });
    await promotion.processNext();
    const patientHistory = await http()
      .get('/api/auth/guest/history')
      .set('authorization', authorization)
      .expect(200);
    expect(patientHistory.body.searches).toMatchObject([
      { term: 'HEART doctor' },
    ]);
    expect(patientHistory.body.conversations).toMatchObject([
      { id: conversation },
    ]);
    const detail = await http()
      .get(`/api/auth/guest/history/conversations/${conversation}`)
      .set('authorization', authorization)
      .expect(200);
    expect(detail.body.messages).toEqual(messages);
    await http()
      .get('/api/auth/guest/history')
      .set('x-guest-token', guestToken)
      .expect(401);

    const otherEmail = 'guest-other-patient@example.com';
    await http()
      .post('/api/auth/register')
      .send(person(otherEmail))
      .expect(201);
    const other = await http()
      .post('/api/auth/verify-email')
      .set('x-guest-token', guestToken)
      .send({ email: otherEmail, code: await lastCode(otherEmail, 1) })
      .expect(200);
    expect(other.body.data.bookingResume).toBeUndefined();
    const otherAuth = `Bearer ${other.body.data.tokens.accessToken}`;
    await http()
      .get(`/api/auth/guest/history/conversations/${conversation}`)
      .set('authorization', otherAuth)
      .expect(404);
    await http()
      .get('/api/auth/guest/history')
      .set('authorization', otherAuth)
      .expect(200, { searches: [], conversations: [] });

    const nextGuest = (
      await http()
        .post('/api/auth/guest')
        .set('x-guest-token', guestToken)
        .expect(201)
    ).body;
    expect(nextGuest.guestToken).not.toBe(guestToken);
    await http()
      .get('/api/auth/guest/history')
      .set('x-guest-token', nextGuest.guestToken)
      .expect(200, { searches: [], conversations: [] });
    const nextIdentity = await app
      .get(GuestSessionsService)
      .authenticate(nextGuest.guestToken);
    expect(nextIdentity.deviceId).toBe(guest.deviceId);
  });

  it('merges into an existing patient, preserving duplicate terms and retrying a failed transfer', async () => {
    const email = 'guest-existing-patient@example.com';
    await http().post('/api/auth/register').send(person(email)).expect(201);
    const verified = await http()
      .post('/api/auth/verify-email')
      .send({ email, code: await lastCode(email, 1) })
      .expect(200);
    const { user, tokens } = verified.body.data;
    const authorization = `Bearer ${tokens.accessToken}`;
    const history = app.get(GuestHistoryService);
    const patient = { userId: user.id };
    await history.rememberSearch(patient, 'Dentist');

    const { guestToken } = (await http().post('/api/auth/guest').expect(201))
      .body;
    const guest = await app.get(GuestSessionsService).authenticate(guestToken);
    await history.rememberSearch({ guestId: guest.id }, 'DENTIST');
    await history.rememberSearch({ guestId: guest.id }, 'Neurology');

    const failedOnce = jest
      .spyOn(history, 'transfer')
      .mockRejectedValueOnce(new Error('temporary failure'));
    try {
      await http()
        .post('/api/auth/guest/claim')
        .set('authorization', authorization)
        .set('x-guest-token', guestToken)
        .expect(200);
      const promotion = app.get(GuestPromotionService);
      await expect(promotion.processNext()).resolves.toBe(true);
      expect(
        (await history.read(patient)).searches.map(({ term }) => term),
      ).toEqual(['Dentist']);
      const { rows } = await db.query(
        'UPDATE guest_promotion_outbox SET available_at = now() WHERE guest_id = $1 RETURNING attempts',
        [guest.id],
      );
      expect(rows).toEqual([{ attempts: 1 }]);
      await expect(promotion.processNext()).resolves.toBe(true);
      await expect(promotion.processNext()).resolves.toBe(false);
      expect(
        (await history.read(patient)).searches.map(({ term }) => term).sort(),
      ).toEqual(['Dentist', 'Neurology']);
    } finally {
      failedOnce.mockRestore();
    }
  });

  it('blocks the eleventh guest AI message and isolates device allowances', async () => {
    const quota = app.get(GuestAiQuotaService);
    const guest = { id: randomUUID(), deviceId: randomUUID() };
    for (let count = 0; count < 10; count++) {
      await quota.reserveMessage(guest);
    }
    await expect(quota.reserveMessage(guest)).rejects.toMatchObject({
      response: { code: 'GUEST_AI_LIMIT_REACHED' },
    });
    await expect(
      quota.reserveMessage({ ...guest, deviceId: randomUUID() }),
    ).resolves.toBeUndefined();
  });
});

describe('CAT-1 and CAT-2 catalog discovery', () => {
  const dental = randomUUID();
  const mainClinic = randomUUID();
  const alternateClinic = randomUUID();
  const closedClinic = randomUUID();
  const sara = randomUUID();
  const secondDoctor = randomUUID();
  const pendingDoctor = randomUUID();
  const closedDoctor = randomUUID();
  const inactiveDoctor = randomUUID();
  const publishedArticle = randomUUID();
  const draftArticle = randomUUID();
  const futureArticle = randomUUID();
  const patientId = randomUUID();
  const newcomerId = randomUUID();
  let patientAuthorization: string;
  let newcomerAuthorization: string;

  beforeAll(async () => {
    const data = app.get<Database>(DRIZZLE);
    const now = new Date();
    await data.insert(specialties).values({ id: dental, name: 'Dentistry' });
    await data.insert(clinics).values([
      { id: mainClinic, name: 'Main Clinic' },
      { id: alternateClinic, name: 'Alternate Clinic' },
      { id: closedClinic, name: 'Closed Clinic', active: false },
    ]);
    await data.insert(doctors).values([
      {
        id: sara,
        name: 'Sara Mahmoud',
        specialtyId: dental,
        verifiedAt: now,
        ratingHundredths: 490,
        completedVisitCount: 29,
      },
      {
        id: secondDoctor,
        name: 'Dentist Tarek',
        specialtyId: dental,
        verifiedAt: now,
        ratingHundredths: 490,
        completedVisitCount: 20,
      },
      {
        id: pendingDoctor,
        name: 'Pending Mahmoud',
        specialtyId: dental,
        ratingHundredths: 500,
      },
      {
        id: closedDoctor,
        name: 'Closed Mahmoud',
        specialtyId: dental,
        verifiedAt: now,
      },
      {
        id: inactiveDoctor,
        name: 'Inactive Mahmoud',
        specialtyId: dental,
        verifiedAt: now,
        active: false,
      },
    ]);
    await data.insert(doctorClinics).values([
      { doctorId: sara, clinicId: mainClinic, feePiastres: 40000 },
      { doctorId: sara, clinicId: alternateClinic, feePiastres: 35050 },
      { doctorId: sara, clinicId: closedClinic, feePiastres: 1000 },
      { doctorId: secondDoctor, clinicId: mainClinic, feePiastres: 50000 },
      { doctorId: pendingDoctor, clinicId: mainClinic, feePiastres: 50000 },
      { doctorId: closedDoctor, clinicId: closedClinic, feePiastres: 50000 },
      { doctorId: inactiveDoctor, clinicId: mainClinic, feePiastres: 50000 },
    ]);
    const article = {
      summary: 'Article summary',
      content: 'Complete article body',
    };
    await data.insert(medicalArticles).values([
      {
        ...article,
        id: publishedArticle,
        title: 'Published',
        publishedAt: now,
      },
      { ...article, id: draftArticle, title: 'Draft' },
      {
        ...article,
        id: futureArticle,
        title: 'Scheduled',
        publishedAt: new Date(now.getTime() + 86400000),
      },
    ]);
    await data.insert(users).values([
      {
        id: patientId,
        name: 'Returning Patient',
        email: 'catalog-returning@example.test',
        phone: '01012345678',
        gender: 'male',
        passwordHash: 'fixture',
        emailVerifiedAt: now,
      },
      {
        id: newcomerId,
        name: 'New Patient',
        email: 'catalog-new@example.test',
        phone: '01012345678',
        gender: 'male',
        passwordHash: 'fixture',
        emailVerifiedAt: now,
      },
    ]);
    await data
      .insert(doctorFavorites)
      .values({ userId: patientId, doctorId: sara });
    await data.insert(notifications).values({ userId: patientId });
    await data.insert(appointments).values([
      {
        userId: patientId,
        doctorId: sara,
        clinicId: mainClinic,
        startsAt: new Date(now.getTime() + 86400000),
        status: 'confirmed',
      },
      {
        userId: patientId,
        doctorId: secondDoctor,
        clinicId: mainClinic,
        startsAt: new Date(now.getTime() - 86400000),
        status: 'completed',
      },
      {
        userId: patientId,
        doctorId: secondDoctor,
        clinicId: mainClinic,
        startsAt: new Date(now.getTime() + 86000000),
        status: 'cancelled',
      },
    ]);
    const sessions = app.get(SessionsService);
    const patient = await sessions.start(data, {
      id: patientId,
      emailVerified: true,
    });
    const newcomer = await sessions.start(data, {
      id: newcomerId,
      emailVerified: true,
    });
    patientAuthorization = `Bearer ${patient.accessToken}`;
    newcomerAuthorization = `Bearer ${newcomer.accessToken}`;
  });

  it('assembles Home with stable public cards, active clinic fees, and private patient sections', async () => {
    const first = await http().get('/api/catalog/home').expect(200);
    expect(first.body.categories).toMatchObject([
      { id: dental, name: 'Dentistry' },
    ]);
    expect(first.body.topDoctors).toMatchObject([
      { id: sara, consultationFee: { amount: 350.5, currency: 'EGP' } },
      { id: secondDoctor },
    ]);
    expect(first.body.articles).toMatchObject([{ id: publishedArticle }]);
    expect(first.body).not.toHaveProperty('patient');
    expect(first.body).not.toHaveProperty('recentVisit');
    expect(first.body.topDoctors[0]).not.toHaveProperty('isFavorite');

    const returning = await http()
      .get('/api/catalog/home')
      .set('authorization', patientAuthorization)
      .expect(200);
    expect(returning.headers['cache-control']).toBe('no-store');
    expect(returning.body).toMatchObject({
      patient: { name: 'Returning Patient' },
      hasUnreadNotifications: true,
      upcomingAppointment: { doctorId: sara },
      recentVisit: { doctorId: secondDoctor },
      topDoctors: [
        { id: sara, isFavorite: true },
        { id: secondDoctor, isFavorite: false },
      ],
    });
    const newcomer = await http()
      .get('/api/catalog/home')
      .set('authorization', newcomerAuthorization)
      .expect(200);
    expect(newcomer.body.patient.name).toBe('New Patient');
    expect(newcomer.body).not.toHaveProperty('upcomingAppointment');
    expect(newcomer.body).not.toHaveProperty('recentVisit');
    expect(newcomer.body.topDoctors[0].isFavorite).toBe(false);
    await http().get('/api/catalog/home').expect(200, first.body);
  });

  it('lists only published articles with readable detail', async () => {
    const list = await http().get('/api/catalog/articles').expect(200);
    expect(list.body).toMatchObject([{ id: publishedArticle }]);
    expect(list.body[0]).not.toHaveProperty('content');
    const published = await http()
      .get(`/api/catalog/articles/${publishedArticle}`)
      .expect(200);
    expect(published.body.content).toBe('Complete article body');
    await http().get(`/api/catalog/articles/${draftArticle}`).expect(404);
    await http().get(`/api/catalog/articles/${futureArticle}`).expect(404);
  });

  it('groups deterministic, case-insensitive partial matches and handles short and empty results', async () => {
    await http()
      .get('/api/catalog/search/suggestions?q=DeN')
      .expect(200, {
        specialties: [{ id: dental, name: 'Dentistry', type: 'Speciality' }],
        doctors: [{ id: secondDoctor, name: 'Dentist Tarek', type: 'Doctor' }],
      });
    await http()
      .get('/api/catalog/search/suggestions?q=mahmoud')
      .expect(200, {
        specialties: [],
        doctors: [{ id: sara, name: 'Sara Mahmoud', type: 'Doctor' }],
      });
    for (const q of ['', 'd', 'not-a-name', '%_']) {
      await http()
        .get('/api/catalog/search/suggestions')
        .query({ q })
        .expect(200, { specialties: [], doctors: [] });
    }
  });

  it('updates history recency, isolates users and guests, and persists deletion', async () => {
    const guest = await http().post('/api/auth/guest').expect(201);
    const path = '/api/catalog/search/history';
    const guestToken = String(guest.body.guestToken);
    await http().get(path).expect(401);
    for (const term of ['Dentistry', 'Cardiology', '  DENTISTRY  ']) {
      await http()
        .post(path)
        .set('x-guest-token', guestToken)
        .send({ term })
        .expect(204);
    }
    const guestHistory = await http()
      .get(path)
      .set('x-guest-token', guestToken)
      .expect(200);
    expect(guestHistory.body).toMatchObject([
      { term: 'DENTISTRY' },
      { term: 'Cardiology' },
    ]);
    await http()
      .get(path)
      .set('authorization', newcomerAuthorization)
      .expect(200, []);
    await http()
      .delete(`${path}/${guestHistory.body[0].id}`)
      .set('authorization', patientAuthorization)
      .expect(204);
    await http()
      .get(path)
      .set('x-guest-token', guestToken)
      .expect(200, guestHistory.body);
    await http()
      .delete(`${path}/${guestHistory.body[0].id}`)
      .set('x-guest-token', guestToken)
      .expect(204);
    const remaining = await http()
      .get(path)
      .set('x-guest-token', guestToken)
      .expect(200);
    expect(remaining.body).toMatchObject([{ term: 'Cardiology' }]);
    await http()
      .post('/api/auth/guest/claim')
      .set('authorization', patientAuthorization)
      .set('x-guest-token', guestToken)
      .expect(200);
    await app.get(GuestPromotionService).processNext();
    const promoted = await http()
      .get(path)
      .set('authorization', patientAuthorization)
      .expect(200);
    expect(promoted.body).toMatchObject([{ term: 'Cardiology' }]);
    await http()
      .delete(path)
      .set('authorization', patientAuthorization)
      .expect(204);
    await http()
      .get(path)
      .set('authorization', patientAuthorization)
      .expect(200, []);
  });

  it('keeps cleared searches deleted when an account has a queued guest transfer', async () => {
    const guest = await http().post('/api/auth/guest').expect(201);
    const token = String(guest.body.guestToken);
    const path = '/api/catalog/search/history';
    await http()
      .post(path)
      .set('x-guest-token', token)
      .send({ term: 'Neurology' })
      .expect(204);
    await http()
      .post('/api/auth/guest/claim')
      .set('authorization', patientAuthorization)
      .set('x-guest-token', token)
      .expect(200);
    await http()
      .delete(path)
      .set('authorization', patientAuthorization)
      .expect(204);
    await app.get(GuestPromotionService).processNext();
    await http()
      .get(path)
      .set('authorization', patientAuthorization)
      .expect(200, []);
  });

  it('invalidates warmed public entries after a catalog event', async () => {
    await http().get('/api/catalog/search/suggestions?q=mahmoud').expect(200);
    const data = app.get<Database>(DRIZZLE);
    await data
      .update(doctors)
      .set({ active: false })
      .where(eq(doctors.id, sara));
    const epochKey = 'docura:v1:catalog:epoch';
    const before = await redis.get(epochKey);
    app
      .get(EventBus)
      .publish(createEvent('doctor.deactivated', { doctorId: sara }));
    for (
      let attempt = 0;
      attempt < 20 && (await redis.get(epochKey)) === before;
      attempt++
    ) {
      await sleep(25);
    }
    expect(await redis.get(epochKey)).not.toBe(before);
    await http().get('/api/catalog/search/suggestions?q=mahmoud').expect(200, {
      specialties: [],
      doctors: [],
    });
    const home = await http().get('/api/catalog/home').expect(200);
    expect(home.body.topDoctors).toMatchObject([{ id: secondDoctor }]);
  });
});
