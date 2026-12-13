import './support/test-env';
import {
  Controller,
  Get,
  type INestApplication,
  type LoggerService,
  Req,
  UseGuards,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { App } from 'supertest/types';
import { AppModule } from '../src/app.module';
import { AuthModule } from '../src/modules/auth/auth.module';
import { type Database, DRIZZLE } from '../src/database/database.module';
import { MailService, type MailMessage } from '../src/mail/mail.module';
import {
  AccessTokenGuard,
  GuestAllowed,
} from '../src/modules/auth/auth.guards';
import { SessionsService } from '../src/modules/auth/sessions.service';
import { REDIS } from '../src/redis/redis.module';
import { FakeRedis } from './support/fake-redis';
import { dropTestDatabase, resetTestDatabase } from './support/test-database';

class FakeMail {
  sent: MailMessage[] = [];
  async send(message: MailMessage): Promise<void> {
    this.sent.push(message);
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

@Controller('api/test-protected')
class ProtectedTestController {
  constructor(
    private readonly jwt: JwtService,
    private readonly sessions: SessionsService,
  ) {}
  // Open to any signed-in user, verified or not: these tests are about sessions, and
  // they use the unverified token that registration returns. Without this, the
  // global RouteAccessGuard would answer 403 EMAIL_NOT_VERIFIED first.
  @Get()
  @GuestAllowed()
  @UseGuards(AccessTokenGuard)
  ok(@Req() req: { user?: { userId: string; sessionId: string } }) {
    // touch injected deps to ensure DI is satisfied in test module context
    void this.jwt;
    void this.sessions;
    return {
      ok: true,
      userId: req.user?.userId,
      sessionId: req.user?.sessionId,
    };
  }
}

const redis = new FakeRedis();
const mail = new FakeMail();
let app: INestApplication<App>;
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

async function lastCode(
  email: string,
  subject: string,
  timeoutMs = 2000,
): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const found = mail.sent
      .filter((m) => m.to === email && m.subject === subject)
      .map((m) => /code is (\d{4})/.exec(m.text)?.[1] ?? '')
      .filter(Boolean)
      .at(-1);
    if (found || Date.now() > deadline) return found ?? '';
    await sleep(25);
  }
}

jest.setTimeout(60_000);

beforeAll(async () => {
  await resetTestDatabase();
  const moduleRef = await Test.createTestingModule({
    imports: [AppModule, AuthModule],
    controllers: [ProtectedTestController],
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
});

afterAll(async () => {
  await app?.close();
  await dropTestDatabase();
});

describe('AUTH-4 session revocation / access-token guard', () => {
  it('valid access token with active session can access protected endpoint', async () => {
    const reg = await http()
      .post('/api/auth/register')
      .send(person('active@example.com'))
      .expect(201);
    const token = (reg.body as { accessToken: string }).accessToken;

    const res = await http()
      .get('/api/test-protected')
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    expect(res.body).toMatchObject({
      ok: true,
      userId: expect.any(String),
      sessionId: expect.any(String),
    });
  });

  it('after password reset, previously issued access token is rejected', async () => {
    const email = 'reset-revoke@example.com';
    const reg = await http().post('/api/auth/register').send(person(email)).expect(201);
    const oldToken = (reg.body as { accessToken: string }).accessToken;

    await http()
      .get('/api/test-protected')
      .set('Authorization', `Bearer ${oldToken}`)
      .expect(200);

    redis.passCooldown(email, 'password_reset');
    await http().post('/api/auth/forgot-password').send({ email }).expect(200);
    const code = await lastCode(email, 'Reset your DOCURA password');
    const verified = await http()
      .post('/api/auth/verify-reset-otp')
      .send({ email, code })
      .expect(200);
    const resetToken = (verified.body as { data: { resetToken: string } }).data
      .resetToken;

    await http()
      .post('/api/auth/reset-password')
      .send({
        resetToken,
        newPassword: 'N3w!passWord',
        confirmPassword: 'N3w!passWord',
      })
      .expect(200);

    const rejected = await http()
      .get('/api/test-protected')
      .set('Authorization', `Bearer ${oldToken}`)
      .expect(401);
    expect(rejected.body).toMatchObject({
      statusCode: 401,
      code: 'UNAUTHENTICATED',
      message: 'Please sign in or create an account to continue.',
    });
  });

  it('revoked session cannot access protected endpoint', async () => {
    const reg = await http()
      .post('/api/auth/register')
      .send(person('revoked@example.com'))
      .expect(201);
    const token = (reg.body as { accessToken: string }).accessToken;
    const jwt = app.get(JwtService);
    const payload = jwt.verify<{ sub: string; sid: string }>(token);

    const db = app.get<Database>(DRIZZLE);
    const sessions = app.get(SessionsService);
    await db.transaction(async (tx) => {
      await sessions.endAll(tx, payload.sub);
    });

    const res = await http()
      .get('/api/test-protected')
      .set('Authorization', `Bearer ${token}`)
      .expect(401);
    expect(res.body).toMatchObject({ statusCode: 401, code: 'UNAUTHENTICATED' });
  });

  it('token cannot access endpoint if its session belongs to a different user', async () => {
    const a = await http()
      .post('/api/auth/register')
      .send(person('owner@example.com'))
      .expect(201);
    const b = await http()
      .post('/api/auth/register')
      .send(person('other@example.com'))
      .expect(201);
    const tokenA = (a.body as { accessToken: string }).accessToken;
    const tokenB = (b.body as { accessToken: string }).accessToken;
    const jwt = app.get(JwtService);
    const payloadA = jwt.verify<{
      sub: string;
      sid: string;
      emailVerified: boolean;
    }>(tokenA);
    const payloadB = jwt.verify<{
      sub: string;
      sid: string;
      emailVerified: boolean;
    }>(tokenB);

    // Forge a token with user B's sub but user A's active session id.
    const forged = await jwt.signAsync({
      sub: payloadB.sub,
      sid: payloadA.sid,
      emailVerified: payloadB.emailVerified,
    });

    const res = await http()
      .get('/api/test-protected')
      .set('Authorization', `Bearer ${forged}`)
      .expect(401);
    expect(res.body).toMatchObject({ statusCode: 401, code: 'UNAUTHENTICATED' });

    // Sanity: original tokens still work (active sessions).
    await http()
      .get('/api/test-protected')
      .set('Authorization', `Bearer ${tokenA}`)
      .expect(200);
    await http()
      .get('/api/test-protected')
      .set('Authorization', `Bearer ${tokenB}`)
      .expect(200);
  });

  it('missing session id is rejected', async () => {
    const jwt = app.get(JwtService);
    const token = await jwt.signAsync({
      sub: '00000000-0000-0000-0000-000000000000',
      sid: '00000000-0000-0000-0000-000000000000',
      emailVerified: true,
    });
    const res = await http()
      .get('/api/test-protected')
      .set('Authorization', `Bearer ${token}`)
      .expect(401);
    expect(res.body).toMatchObject({ code: 'UNAUTHENTICATED' });
  });
});

