import './support/test-env'; // must come before AppModule
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { Client } from 'pg';
import request from 'supertest';
import type { App } from 'supertest/types';
import { AppModule } from '../src/app.module';
import { EventBus } from '../src/common/events/event-bus';
import { MailService, type MailMessage } from '../src/mail/mail.module';
import { REDIS } from '../src/redis/redis.module';
import { FakeRedis } from './support/fake-redis';
import { dropTestDatabase, resetTestDatabase } from './support/test-database';
import { testDatabaseUrl } from './support/test-env';

/**
 * AUTH-3: sign in and sign out with email and password, persistent sessions with
 * rotating refresh tokens, lockout after 10 failures, no account enumeration.
 */

class FakeMail {
  sent: MailMessage[] = [];
  send(message: MailMessage): Promise<void> {
    this.sent.push(message);
    return Promise.resolve();
  }
}

interface Tokens {
  accessToken: string;
  accessTokenExpiresIn: number;
  refreshToken: string;
  refreshTokenExpiresAt: string;
}

interface SignInBody {
  code: string;
  message: string;
  data: {
    user: { id: string; name: string; email: string; emailVerified: boolean };
    tokens: Tokens;
  };
}

const PASSWORD = 'Str0ng!pass';
const redis = new FakeRedis();
const mail = new FakeMail();
let app: INestApplication<App>;
let db: Client;
const http = () => request(app.getHttpServer());
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

async function verificationCode(email: string): Promise<string> {
  const deadline = Date.now() + 2_000;
  for (;;) {
    const code = mail.sent
      .filter((m) => m.to === email)
      .map((m) => /code is (\d{4})/.exec(m.text)?.[1])
      .at(-1);
    if (code || Date.now() > deadline) return code ?? '';
    await sleep(25);
  }
}

/** Registers and verifies a patient; returns their user id. */
async function verifiedPatient(email: string, name = 'Mona Hassan') {
  await http()
    .post('/api/auth/register')
    .send({
      name,
      email,
      phone: '01012345678',
      gender: 'female',
      password: PASSWORD,
      confirmPassword: PASSWORD,
    })
    .expect(201);
  const res = await http()
    .post('/api/auth/verify-email')
    .send({ email, code: await verificationCode(email) })
    .expect(200);
  return (res.body as SignInBody).data.user.id;
}

const signIn = (email: string, password = PASSWORD) =>
  http().post('/api/auth/sign-in').send({ email, password });

async function tokensFor(email: string): Promise<Tokens> {
  const res = await signIn(email).expect(200);
  return (res.body as SignInBody).data.tokens;
}

/** A route that needs a signed-in patient, used to check if a token still works. */
const probe = (accessToken: string) =>
  http()
    .get('/api/auth/guest/history')
    .set('authorization', `Bearer ${accessToken}`);

async function activeSessions(userId: string): Promise<number> {
  const { rows } = await db.query<{ n: number }>(
    'SELECT count(*)::int AS n FROM user_sessions WHERE user_id = $1 AND revoked_at IS NULL',
    [userId],
  );
  return rows[0].n;
}

jest.setTimeout(60_000);

beforeAll(async () => {
  await resetTestDatabase();
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(REDIS)
    .useValue(redis)
    .overrideProvider(MailService)
    .useValue(mail)
    .compile();
  app = moduleRef.createNestApplication({ logger: false });
  await app.init();
  db = new Client({ connectionString: testDatabaseUrl });
  await db.connect();
});

afterAll(async () => {
  await db?.end();
  await app?.close();
  await dropTestDatabase();
});

afterEach(() => jest.restoreAllMocks());

describe('AUTH-3 sign in and sign out', () => {
  it('signs in a verified patient with the email in any letter case', async () => {
    const id = await verifiedPatient('sign-in@example.com', 'Mona Hassan');

    const res = await signIn('  SIGN-IN@Example.COM ').expect(200);
    const body = res.body as SignInBody;
    expect(body.code).toBe('SIGNED_IN');
    expect(body.data.user).toEqual({
      id,
      name: 'Mona Hassan', // for the personalized greeting on Home
      email: 'sign-in@example.com',
      emailVerified: true,
    });
    expect(body.data.tokens.accessTokenExpiresIn).toBe(900);
    const refreshDays =
      (Date.parse(body.data.tokens.refreshTokenExpiresAt) - Date.now()) /
      86_400_000;
    expect(refreshDays).toBeGreaterThan(29.9); // stays signed in across restarts

    await probe(body.data.tokens.accessToken).expect(200);
  });

  it('rejects a malformed email with "Invalid email address"', async () => {
    const res = await signIn('not-an-email', 'whatever').expect(400);
    expect(res.body).toMatchObject({
      errors: [{ field: 'email', message: 'Invalid email address' }],
    });
  });

  it('answers an unknown email and a wrong password identically', async () => {
    await verifiedPatient('known@example.com');

    const unknown = await signIn('nobody@example.com').expect(401);
    const wrongPassword = await signIn(
      'known@example.com',
      'Wr0ng!pass',
    ).expect(401);
    expect(unknown.body).toEqual(wrongPassword.body);
    expect(unknown.body).toEqual({
      statusCode: 401,
      code: 'INVALID_CREDENTIALS',
      message: 'Invalid email or password.',
    });
  });

  it('locks the account for 15 minutes after 10 consecutive failures; a success resets the count', async () => {
    const email = 'lockout@example.com';
    await verifiedPatient(email);

    for (let i = 0; i < 9; i++) {
      await signIn(email, 'Wr0ng!pass').expect(401);
    }
    await signIn(email).expect(200); // resets the counter

    for (let i = 0; i < 9; i++) {
      await signIn(email, 'Wr0ng!pass').expect(401);
    }
    const locked = await signIn(email, 'Wr0ng!pass').expect(429);
    expect(locked.body).toEqual({
      statusCode: 429,
      code: 'LOGIN_ACCOUNT_LOCKED',
      message:
        'Too many failed login attempts. Please try again in 15 minute(s).',
      details: { retryAfterSeconds: 900 },
    });

    // Even the right password is refused while locked.
    await signIn(email).expect(429);

    // 15 minutes later the lock has expired.
    const lock = redis.store.get(`docura:v1:auth:login:${email}:lock`);
    expect(lock).toBeDefined();
    lock!.expiresAt = Date.now() - 1;
    await signIn(email).expect(200);
  });

  it('sends an unverified account with the right password to email verification', async () => {
    const email = 'not-verified@example.com';
    await http()
      .post('/api/auth/register')
      .send({
        name: 'Omar Said',
        email,
        phone: '01112345678',
        gender: 'male',
        password: PASSWORD,
        confirmPassword: PASSWORD,
      })
      .expect(201);

    const res = await signIn(email).expect(403);
    expect(res.body).toMatchObject({
      code: 'EMAIL_NOT_VERIFIED',
      details: { action: 'VERIFY_EMAIL' },
    });

    // A wrong password does not reveal that the account exists but is unverified.
    const wrong = await signIn(email, 'Wr0ng!pass').expect(401);
    expect(wrong.body).toMatchObject({ code: 'INVALID_CREDENTIALS' });
  });

  it('signing out ends only this device; "sign out everywhere" ends every device', async () => {
    const email = 'two-devices@example.com';
    const userId = await verifiedPatient(email);
    const phone = await tokensFor(email);
    const tablet = await tokensFor(email);

    await http()
      .post('/api/auth/sign-out')
      .set('authorization', `Bearer ${phone.accessToken}`)
      .expect(200, {
        code: 'SIGNED_OUT',
        message: 'You have signed out successfully.',
      });

    await probe(phone.accessToken).expect(401);
    await http()
      .post('/api/auth/refresh')
      .send({ refreshToken: phone.refreshToken })
      .expect(401);
    await probe(tablet.accessToken).expect(200); // the other device stays signed in

    const laptop = await tokensFor(email);
    const before = await activeSessions(userId);
    const all = await http()
      .post('/api/auth/sign-out-all')
      .set('authorization', `Bearer ${tablet.accessToken}`)
      .expect(200);
    expect(all.body).toEqual({
      code: 'SIGNED_OUT_ALL',
      message: 'You have signed out from all devices.',
      data: { sessionsEnded: before },
    });
    expect(await activeSessions(userId)).toBe(0);

    await probe(tablet.accessToken).expect(401);
    await probe(laptop.accessToken).expect(401);
    await http()
      .post('/api/auth/refresh')
      .send({ refreshToken: laptop.refreshToken })
      .expect(401);
  });

  it('sign out needs a signed-in user', async () => {
    const res = await http().post('/api/auth/sign-out').expect(401);
    expect(res.body).toMatchObject({ code: 'UNAUTHENTICATED' });
  });

  it('a user who has not verified their email yet can still sign out', async () => {
    const registered = await http()
      .post('/api/auth/register')
      .send({
        name: 'Laila Adel',
        email: 'leaving-early@example.com',
        phone: '01212345678',
        gender: 'female',
        password: PASSWORD,
        confirmPassword: PASSWORD,
      })
      .expect(201);
    const { accessToken } = registered.body as Tokens;

    // Still blocked from routes for verified patients...
    const blocked = await http()
      .post('/api/auth/guest/claim')
      .set('authorization', `Bearer ${accessToken}`)
      .expect(403);
    expect(blocked.body).toMatchObject({ code: 'EMAIL_NOT_VERIFIED' });
    // ...but allowed to sign out, after which the token is dead.
    await http()
      .post('/api/auth/sign-out')
      .set('authorization', `Bearer ${accessToken}`)
      .expect(200);
    await http()
      .post('/api/auth/sign-out')
      .set('authorization', `Bearer ${accessToken}`)
      .expect(401);
  });
});

describe('AUTH-3 refresh tokens', () => {
  it('rotates the refresh token on every use', async () => {
    const email = 'rotate@example.com';
    await verifiedPatient(email);
    const first = await tokensFor(email);

    const res = await http()
      .post('/api/auth/refresh')
      .send({ refreshToken: first.refreshToken })
      .expect(200);
    const second = res.body as Tokens;
    expect(second.refreshToken).not.toBe(first.refreshToken);
    await probe(second.accessToken).expect(200);

    const { rows } = await db.query<{ token_hash: string }>(
      'SELECT token_hash FROM refresh_tokens',
    );
    const stored = rows.map((row) => row.token_hash);
    expect(stored).not.toContain(first.refreshToken); // stored hashed only
    expect(stored).not.toContain(second.refreshToken);
  });

  it('replaying a used refresh token ends the whole session and raises a security event', async () => {
    const email = 'replay@example.com';
    const userId = await verifiedPatient(email);
    const stolen = await tokensFor(email);
    const publish = jest.spyOn(app.get(EventBus), 'publish');

    const rotated = (
      await http()
        .post('/api/auth/refresh')
        .send({ refreshToken: stolen.refreshToken })
        .expect(200)
    ).body as Tokens;

    const replay = await http()
      .post('/api/auth/refresh')
      .send({ refreshToken: stolen.refreshToken })
      .expect(401);
    expect(replay.body).toMatchObject({ code: 'INVALID_REFRESH_TOKEN' });

    expect(publish).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'auth.refresh_token_reused',
        payload: expect.objectContaining({ userId }) as unknown,
      }),
    );

    // The legitimate holder of the rotated token is signed out too.
    await http()
      .post('/api/auth/refresh')
      .send({ refreshToken: rotated.refreshToken })
      .expect(401);
    await probe(rotated.accessToken).expect(401);
  });

  it('rejects an unknown or malformed refresh token', async () => {
    await http()
      .post('/api/auth/refresh')
      .send({ refreshToken: 'not-a-real-token' })
      .expect(401);
    const res = await http().post('/api/auth/refresh').send({}).expect(400);
    expect(res.body).toMatchObject({
      errors: [expect.objectContaining({ field: 'refreshToken' })],
    });
  });
});
