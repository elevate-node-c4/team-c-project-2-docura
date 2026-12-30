import './support/test-env'; // must come before AppModule
import type { INestApplication } from '@nestjs/common';
import type { OpenAPIObject, SchemaObject } from '@nestjs/swagger';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { App } from 'supertest/types';
import { AppModule } from '../src/app.module';
import {
  addCardSchema,
  editCardSchema,
} from '../src/modules/payment/payment-methods.dto';
import { checkoutSchema } from '../src/modules/payment/checkout.dto';
import { REDIS } from '../src/redis/redis.module';
import { setupSwagger } from '../src/swagger';
import { FakeRedis } from './support/fake-redis';

/** The Swagger page at /api/docs, made from our zod schemas. */

async function startApp() {
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(REDIS)
    .useValue(new FakeRedis())
    .compile();
  const app = moduleRef.createNestApplication<INestApplication<App>>({
    logger: false,
  });
  setupSwagger(app);
  await app.init();
  return app;
}

async function readDocs(app: INestApplication<App>) {
  const res = await request(app.getHttpServer())
    .get('/api/docs-json')
    .expect(200);
  return res.body as OpenAPIObject;
}

/** The names of the fields of one endpoint, like "query:limit". */
function fieldsOf(docs: OpenAPIObject, path: string, method: 'get' | 'post') {
  const fields = docs.paths[path][method]?.parameters ?? [];
  return fields.map((field) =>
    'in' in field ? `${field.in}:${field.name}` : '',
  );
}

type Operation = OpenAPIObject['paths'][string]['post'];

/** What the page says about the JSON body of an endpoint. */
function bodyOf(operation: Operation) {
  const body = operation?.requestBody;
  const schema =
    body && 'content' in body
      ? body.content['application/json'].schema
      : undefined;
  return schema as SchemaObject | undefined;
}

/** The body the page fills in when you click "Try it out". */
function exampleOf(operation: Operation) {
  const fields = Object.entries(bodyOf(operation)?.properties ?? {});
  return Object.fromEntries(
    fields.map(([name, field]) => [
      name,
      'example' in field ? (field.example as unknown) : undefined,
    ]),
  );
}

let app: INestApplication<App>;
let docs: OpenAPIObject;

beforeAll(async () => {
  app = await startApp();
  docs = await readDocs(app);
});

afterAll(async () => {
  await app?.close();
});

it('opens the page', async () => {
  const res = await request(app.getHttpServer()).get('/api/docs').expect(200);
  expect(res.headers['content-type']).toContain('text/html');
});

it('shows the body fields of sign in, made from the zod schema', () => {
  const body = docs.paths['/api/auth/sign-in'].post?.requestBody;
  expect(body).toMatchObject({
    content: {
      'application/json': {
        schema: {
          type: 'object',
          properties: {
            email: { type: 'string' },
            password: { type: 'string' },
          },
          required: ['email', 'password'],
        },
      },
    },
  });
});

it('shows each query field of a list, with its default', () => {
  expect(fieldsOf(docs, '/api/catalog/categories', 'get')).toEqual([
    'query:limit',
    'query:offset',
  ]);
  const limit = docs.paths['/api/catalog/categories'].get?.parameters?.[0];
  expect(limit).toMatchObject({
    required: false,
    schema: { type: 'integer', default: 20, minimum: 1, maximum: 50 },
  });
});

it('shows the guest token header as optional', () => {
  const header = docs.paths['/api/auth/verify-email'].post?.parameters?.find(
    (field) => 'name' in field && field.name === 'x-guest-token',
  );
  expect(header).toMatchObject({ in: 'header', required: false });
});

it('lets the user send a sign-in token or a guest token', () => {
  expect(docs.components?.securitySchemes).toEqual({
    bearer: expect.objectContaining({ type: 'http', scheme: 'bearer' }),
    guest: { type: 'apiKey', in: 'header', name: 'x-guest-token' },
  });
  expect(docs.security).toEqual([{ bearer: [] }, { guest: [] }]);
});

it('groups the endpoints by controller', () => {
  expect(docs.paths['/api/auth/sign-in'].post?.tags).toEqual(['Auth']);
  expect(docs.paths['/api/catalog/home'].get?.tags).toEqual(['Catalog']);
});

it('shows the saved card endpoints, with examples that can be sent as they are', () => {
  const cards = docs.paths['/api/payment/cards'];
  const card = docs.paths['/api/payment/cards/{cardId}'];
  expect(cards.get?.tags).toEqual(['PaymentMethods']);
  expect(card.delete).toBeDefined();

  expect(bodyOf(cards.post)).toMatchObject({
    properties: {
      paymentMethodId: { type: 'string', example: 'pm_card_visa' },
      holderName: { type: 'string', example: 'Ahmed Mohamed' },
    },
    required: ['paymentMethodId', 'holderName'],
  });
  // The date is typed as "MM/YY"; our code splits it after that.
  expect(bodyOf(card.patch)).toMatchObject({
    properties: {
      holderName: { type: 'string', example: 'Ahmed Mohamed' },
      expiry: { type: 'string', example: '08/30' },
    },
  });

  for (const [schema, body] of [
    [addCardSchema, exampleOf(cards.post)],
    [editCardSchema, exampleOf(card.patch)],
  ] as const) {
    expect(schema.safeParse(body).success).toBe(true);
  }
});

it('shows the checkout endpoint with its key and a ready example', () => {
  const path = '/api/payment/checkout';
  expect(docs.paths[path].post?.tags).toEqual(['Checkout']);
  expect(fieldsOf(docs, path, 'post')).toEqual(['header:idempotency-key']);
  const example = bodyOf(docs.paths[path].post)?.example as unknown;
  expect(checkoutSchema.safeParse(example).success).toBe(true);
});

it('adds the fields only once, even when the app starts twice', async () => {
  const secondApp = await startApp();
  try {
    const secondDocs = await readDocs(secondApp);
    expect(fieldsOf(secondDocs, '/api/catalog/categories', 'get')).toEqual([
      'query:limit',
      'query:offset',
    ]);
    expect(secondDocs.paths['/api/catalog/categories'].get?.tags).toEqual([
      'Catalog',
    ]);
  } finally {
    await secondApp.close();
  }
});

it('shows a file button and the admin key box for a prescription upload', () => {
  const path = '/api/admin/appointments/{appointmentId}/prescription';
  const operation = docs.paths[path].post;
  expect(operation?.requestBody).toMatchObject({
    content: {
      'multipart/form-data': {
        schema: { properties: { file: { type: 'string', format: 'binary' } } },
      },
    },
  });
  expect(fieldsOf(docs, path, 'post')).toEqual(
    expect.arrayContaining(['header:x-admin-key', 'path:appointmentId']),
  );
});

it('shows a box for the tab and the page of My Bookings', () => {
  expect(fieldsOf(docs, '/api/appointments', 'get')).toEqual([
    'query:tab',
    'query:page',
    'query:limit',
  ]);
});
