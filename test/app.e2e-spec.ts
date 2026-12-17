import './support/test-env'; // must come before AppModule
import { Test, TestingModule } from '@nestjs/testing';
import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { App } from 'supertest/types';
import { AppModule } from './../src/app.module';
import { REDIS } from './../src/redis/redis.module';
import { FakeRedis } from './support/fake-redis';
import { dropTestDatabase, resetTestDatabase } from './support/test-database';

describe('App (e2e): health, errors and correlation ids', () => {
  let app: INestApplication<App>;
  const redis = new FakeRedis();
  const http = () => request(app.getHttpServer());

  beforeAll(async () => {
    await resetTestDatabase();
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(REDIS)
      .useValue(redis)
      .compile();

    app = moduleFixture.createNestApplication({ logger: false });
    await app.init();
  });

  afterAll(async () => {
    await app?.close();
    await dropTestDatabase();
  });

  afterEach(() => {
    redis.failing = false;
  });

  it('GET /api/health is public and reports PostgreSQL and Redis', async () => {
    await http()
      .get('/api/health')
      .expect(200, { status: 'ok', database: 'up', redis: 'up' });
  });

  it('GET /api/health answers 503 when Redis is down', async () => {
    redis.failing = true;
    const res = await http().get('/api/health').expect(503);
    expect(res.body).toEqual({
      statusCode: 503,
      code: 'SERVICE_UNAVAILABLE',
      message: 'DOCURA is not ready to serve requests.',
      details: { database: 'up', redis: 'down' },
    });
  });

  it('an unknown route gets the standard error shape', async () => {
    const res = await http().get('/api/does-not-exist').expect(404);
    expect(res.body).toEqual({
      statusCode: 404,
      code: 'NOT_FOUND',
      message: 'Cannot GET /api/does-not-exist',
    });
  });

  it('malformed JSON gets the standard error shape', async () => {
    const res = await http()
      .post('/api/auth/sign-in')
      .set('content-type', 'application/json')
      .send('{"email": ')
      .expect(400);
    expect(res.body).toMatchObject({ statusCode: 400, code: 'BAD_REQUEST' });
  });

  it('every response carries a correlation id, and a safe one sent by the client is kept', async () => {
    const generated = await http().get('/api/health');
    expect(generated.headers['x-correlation-id']).toMatch(/^[0-9a-f-]{36}$/);

    const kept = await http()
      .get('/api/does-not-exist')
      .set('x-correlation-id', 'mobile-app-1234');
    expect(kept.headers['x-correlation-id']).toBe('mobile-app-1234');
  });
});
