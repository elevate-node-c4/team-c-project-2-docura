import './support/test-env';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { and, eq, sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import type { App } from 'supertest/types';
import { AppModule } from '../src/app.module';
import { type Database, DRIZZLE } from '../src/database/database.module';
import {
  clinics,
  doctorClinics,
  doctors,
  paymentCards,
  paymentCustomers,
  slotHolds,
  slots,
  specialties,
  users,
} from '../src/database/schema';
import { SessionsService } from '../src/modules/auth/sessions.service';
import { cairoDay, offsetDay } from '../src/modules/booking/cairo-time';
import { CardProvider } from '../src/modules/payment/card-provider';
import { PaymentMethodsService } from '../src/modules/payment/payment-methods.service';
import { PaymentErrors } from '../src/modules/payment/payment.errors';
import { REDIS } from '../src/redis/redis.module';
import { FakeCardProvider } from './support/fake-card-provider';
import { FakeRedis } from './support/fake-redis';
import { dropTestDatabase, resetTestDatabase } from './support/test-database';

let app: INestApplication<App>;
let db: Database;
let stripe: FakeCardProvider;
let userA: string;
let userB: string;
let authA: string;
let authB: string;
let authUnverified: string;
let doctorId: string;
let clinicId: string;
let holdA: string;
let expiredHoldA: string;

const nextYear = new Date().getFullYear() + 1;
const yy = (year: number) => String(year % 100).padStart(2, '0');

// Each test uses new card ids, so tests don't depend on each other.
let counter = 0;
const newCard = (kind: string) => `pm_${kind}_${++counter}`;

const api = () => request(app.getHttpServer());
const cards = (auth: string) =>
  api().get('/api/payment/cards').set('authorization', auth);
const addCard = (auth: string, body: object) =>
  api().post('/api/payment/cards').set('authorization', auth).send(body);
const editCard = (auth: string, cardId: string, body: object) =>
  api()
    .patch(`/api/payment/cards/${cardId}`)
    .set('authorization', auth)
    .send(body);
const deleteCard = (auth: string, cardId: string) =>
  api().delete(`/api/payment/cards/${cardId}`).set('authorization', auth);

async function savedCardId(auth: string, kind = 'visa'): Promise<string> {
  const response = await addCard(auth, {
    paymentMethodId: newCard(kind),
    holderName: 'Ahmed Mohamed',
  }).expect(201);
  return (response.body as { data: { id: string } }).data.id;
}

/** A new verified patient with no cards. Returns their Authorization header. */
async function newPatient(email: string): Promise<string> {
  const [user] = await db
    .insert(users)
    .values({
      name: 'New Patient',
      email,
      phone: '01012345678',
      gender: 'female',
      passwordHash: 'test',
      emailVerifiedAt: new Date(),
    })
    .returning();
  const sessions = app.get(SessionsService);
  const session = await sessions.start(db, {
    id: user.id,
    emailVerified: true,
  });
  return 'Bearer ' + session.accessToken;
}

async function rowsFor(userId: string) {
  return db.select().from(paymentCards).where(eq(paymentCards.userId, userId));
}

beforeAll(async () => {
  await resetTestDatabase();
  stripe = new FakeCardProvider();
  const module = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(REDIS)
    .useValue(new FakeRedis())
    .overrideProvider(CardProvider)
    .useValue(stripe)
    .compile();
  app = module.createNestApplication();
  await app.init();
  db = app.get<Database>(DRIZZLE);

  const [a, b, c] = await db
    .insert(users)
    .values(
      [true, true, false].map((verified, index) => ({
        name: 'Card Patient',
        email: `patient-card-${index}@example.test`,
        phone: '01012345678',
        gender: 'female' as const,
        passwordHash: 'test',
        emailVerifiedAt: verified ? new Date() : null,
      })),
    )
    .returning();
  userA = a.id;
  userB = b.id;
  const sessions = app.get(SessionsService);
  const token = async (id: string, emailVerified: boolean) =>
    'Bearer ' + (await sessions.start(db, { id, emailVerified })).accessToken;
  authA = await token(a.id, true);
  authB = await token(b.id, true);
  authUnverified = await token(c.id, false);

  // A doctor, a clinic and two slots tomorrow, for the price summary tests.
  const [specialty] = await db
    .insert(specialties)
    .values({ name: 'Card Cardiology' })
    .returning();
  const [doctor] = await db
    .insert(doctors)
    .values({
      name: 'Card Doctor',
      specialtyId: specialty.id,
      verifiedAt: new Date(),
    })
    .returning();
  doctorId = doctor.id;
  const [clinic] = await db
    .insert(clinics)
    .values({ name: 'Maadi Clinic' })
    .returning();
  clinicId = clinic.id;
  await db
    .insert(doctorClinics)
    .values({ doctorId, clinicId, feePiastres: 20000 });
  const [slot1, slot2] = await db
    .insert(slots)
    .values(
      [1, 2].map((hour) => ({
        doctorId,
        clinicId,
        startsAt: sql`now() + interval '1 day' + ${hour} * interval '1 hour'`,
        endsAt: sql`now() + interval '1 day' + ${hour} * interval '1 hour' + interval '30 minutes'`,
      })),
    )
    .returning();
  const [active, expired] = await db
    .insert(slotHolds)
    .values([
      {
        slotId: slot1.id,
        userId: userA,
        feePiastres: 20000,
        expiresAt: sql`now() + interval '10 minutes'`,
      },
      {
        slotId: slot2.id,
        userId: userA,
        feePiastres: 20000,
        createdAt: sql`now() - interval '20 minutes'`,
        expiresAt: sql`now() - interval '10 minutes'`,
      },
    ])
    .returning();
  holdA = active.id;
  expiredHoldA = expired.id;
});

afterAll(async () => {
  await app?.close();
  await dropTestDatabase();
});

describe('who can use saved cards', () => {
  it('refuses guests with 401 and unverified users with 403', async () => {
    const guest = await api().get('/api/payment/cards').expect(401);
    expect(guest.body).toMatchObject({ code: 'UNAUTHENTICATED' });

    const unverified = await cards(authUnverified).expect(403);
    expect(unverified.body).toMatchObject({ code: 'EMAIL_NOT_VERIFIED' });

    await addCard(authUnverified, {
      paymentMethodId: newCard('visa'),
      holderName: 'Ahmed Mohamed',
    }).expect(403);
  });
});

describe('every payment endpoint needs a verified patient', () => {
  const cardPath = `/api/payment/cards/${randomUUID()}`;

  it.each([
    ['get', '/api/payment/cards'],
    ['post', '/api/payment/cards'],
    ['patch', cardPath],
    ['delete', cardPath],
    ['get', `/api/payment/holds/${randomUUID()}/summary`],
  ] as const)(
    '%s %s: 401 for a guest, 403 when the email is not verified',
    async (method, path) => {
      const guest = await api()[method](path).expect(401);
      expect(guest.body.code).toBe('UNAUTHENTICATED');

      const unverified = await api()
        [method](path)
        .set('authorization', authUnverified)
        .expect(403);
      expect(unverified.body.code).toBe('EMAIL_NOT_VERIFIED');
    },
  );
});

describe('Add New Card', () => {
  it('saves a card and shows only brand, masked last 4 digits, name and expiry', async () => {
    const token = newCard('visa');
    const response = await addCard(authA, {
      paymentMethodId: token,
      holderName: '  Ahmed Mohamed  ',
    }).expect(201);

    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.body.code).toBe('CARD_SAVED');
    expect(response.body.data).toEqual({
      id: expect.any(String),
      brand: 'visa',
      last4: '4242',
      maskedNumber: '**** **** **** 4242',
      holderName: 'Ahmed Mohamed',
      expiry: `12/${yy(nextYear)}`,
      expiryMonth: 12,
      expiryYear: nextYear,
      expired: false,
    });
    // The provider's id stays on the server.
    expect(JSON.stringify(response.body)).not.toContain('pm_');
    expect(stripe.holderNames.get(token)).toBe('Ahmed Mohamed');

    const list = await cards(authA).expect(200);
    expect(
      list.body.data.cards.map((card: { id: string }) => card.id),
    ).toContain(response.body.data.id);
  });

  it('has no place in the database for a card number or CCV', async () => {
    const { rows } = await db.execute<{ column_name: string }>(
      sql`select column_name from information_schema.columns where table_name = 'payment_cards'`,
    );
    const columns = rows.map((row) => row.column_name).sort();
    expect(columns).toEqual([
      'brand',
      'created_at',
      'deleted_at',
      'expiry_month',
      'expiry_year',
      'holder_name',
      'id',
      'last4',
      'provider_ref',
      'user_id',
    ]);
  });

  it('refuses a card number or CCV sent to our server, and never sends it back', async () => {
    const before = (await rowsFor(userB)).length;
    const response = await addCard(authB, {
      paymentMethodId: newCard('visa'),
      holderName: 'Ahmed Mohamed',
      cardNumber: '4242424242424242',
      ccv: '123',
    }).expect(400);

    expect(response.body.code).toBe('VALIDATION_FAILED');
    expect(response.body.errors).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ field: 'cardNumber' }),
        expect.objectContaining({ field: 'ccv' }),
      ]),
    );
    expect(response.text).not.toContain('4242424242424242');
    expect(await rowsFor(userB)).toHaveLength(before);
  });

  it('names each missing or wrong field, like the screen does', async () => {
    const empty = await addCard(authA, {}).expect(400);
    expect(empty.body.errors).toEqual(
      expect.arrayContaining([
        {
          field: 'paymentMethodId',
          message: 'Enter Card Number',
          code: expect.any(String),
        },
        {
          field: 'holderName',
          message: 'Enter Full Name',
          code: expect.any(String),
        },
      ]),
    );

    for (const holderName of ['', ' ', 'A', 'Ahmed 2', 'x'.repeat(61)]) {
      const response = await addCard(authA, {
        paymentMethodId: newCard('visa'),
        holderName,
      }).expect(400);
      expect(response.body.errors[0].field).toBe('holderName');
    }

    const notStripe = await addCard(authA, {
      paymentMethodId: '4242424242424242',
      holderName: 'Ahmed Mohamed',
    }).expect(400);
    expect(notStripe.body.errors[0].field).toBe('paymentMethodId');
    expect(notStripe.text).not.toContain('4242424242424242');
  });

  it('accepts an Arabic name', async () => {
    const response = await addCard(authB, {
      paymentMethodId: newCard('mastercard'),
      holderName: 'أحمد محمد',
    }).expect(201);
    expect(response.body.data.holderName).toBe('أحمد محمد');
  });

  it.each(['Al', 'x'.repeat(60), "Mary-Jane O'Neil Jr."])(
    'accepts the name "%s"',
    async (holderName) => {
      const response = await addCard(authB, {
        paymentMethodId: newCard('visa'),
        holderName,
      }).expect(201);
      expect(response.body.data.holderName).toBe(holderName);
    },
  );

  it('answers 503 and saves nothing when Stripe is down, and the same card works later', async () => {
    const before = (await rowsFor(userA)).length;
    const body = {
      paymentMethodId: newCard('visa'),
      holderName: 'Ahmed Mohamed',
    };
    jest
      .spyOn(stripe, 'attachCard')
      .mockRejectedValueOnce(PaymentErrors.providerUnavailable());

    const response = await addCard(authA, body).expect(503);
    expect(response.body.code).toBe('PAYMENT_PROVIDER_UNAVAILABLE');
    expect(await rowsFor(userA)).toHaveLength(before);

    await addCard(authA, body).expect(201);
    expect(await rowsFor(userA)).toHaveLength(before + 1);
  });

  it('saves nothing when Stripe refuses the card', async () => {
    const before = (await rowsFor(userA)).length;
    const response = await addCard(authA, {
      paymentMethodId: newCard('declined'),
      holderName: 'Ahmed Mohamed',
    }).expect(400);
    expect(response.body).toMatchObject({
      code: 'CARD_NOT_ACCEPTED',
      errors: [expect.objectContaining({ field: 'paymentMethodId' })],
    });
    expect(await rowsFor(userA)).toHaveLength(before);
  });

  it('refuses an expired card and takes it off the Stripe customer again', async () => {
    const before = (await rowsFor(userA)).length;
    const token = newCard('expired');
    const response = await addCard(authA, {
      paymentMethodId: token,
      holderName: 'Ahmed Mohamed',
    }).expect(400);
    expect(response.body.code).toBe('CARD_EXPIRED');
    expect(stripe.detached).toContain(token);
    expect(await rowsFor(userA)).toHaveLength(before);
  });

  it('saves the card once when Add is tapped twice, one after the other or at the same time', async () => {
    const before = (await rowsFor(userA)).length;
    const body = {
      paymentMethodId: newCard('visa'),
      holderName: 'Ahmed Mohamed',
    };
    const first = await addCard(authA, body).expect(201);
    const attachCalls = stripe.attachCalls;
    const again = await addCard(authA, body).expect(201);
    expect(again.body.data.id).toBe(first.body.data.id);
    expect(stripe.attachCalls).toBe(attachCalls); // Stripe isn't asked again

    const twin = {
      paymentMethodId: newCard('visa'),
      holderName: 'Ahmed Mohamed',
    };
    // Slow Stripe down, so both requests pass the "already saved?" check
    // before either one saves the card.
    stripe.attachDelayMs = 150;
    let one: request.Response;
    let two: request.Response;
    try {
      [one, two] = await Promise.all([
        addCard(authA, twin),
        addCard(authA, twin),
      ]);
    } finally {
      stripe.attachDelayMs = 0;
    }
    expect([one.status, two.status]).toEqual([201, 201]);
    expect(one.body.data.id).toBe(two.body.data.id);

    expect(await rowsFor(userA)).toHaveLength(before + 2);
  });

  it('makes one Stripe customer per user, even for first cards added at the same time', async () => {
    const [user] = await db
      .insert(users)
      .values({
        name: 'New Patient',
        email: 'patient-card-new@example.test',
        phone: '01012345678',
        gender: 'male',
        passwordHash: 'test',
        emailVerifiedAt: new Date(),
      })
      .returning();
    const sessions = app.get(SessionsService);
    const auth =
      'Bearer ' +
      (await sessions.start(db, { id: user.id, emailVerified: true }))
        .accessToken;

    await Promise.all([
      addCard(auth, {
        paymentMethodId: newCard('visa'),
        holderName: 'Mona Ali',
      }),
      addCard(auth, {
        paymentMethodId: newCard('mastercard'),
        holderName: 'Mona Ali',
      }),
    ]);
    await addCard(auth, {
      paymentMethodId: newCard('visa'),
      holderName: 'Mona Ali',
    }).expect(201);

    const customers = await db
      .select()
      .from(paymentCustomers)
      .where(eq(paymentCustomers.userId, user.id));
    expect(customers).toHaveLength(1);
    const owners = new Set(
      (await rowsFor(user.id)).map((card) =>
        stripe.cardOwners.get(card.providerRef),
      ),
    );
    expect([...owners]).toEqual([customers[0].providerRef]);
  });
});

describe('Payment Method list', () => {
  it('lists newest first, chooses the newest card that has not expired, and never an expired one', async () => {
    const [user] = await db
      .insert(users)
      .values({
        name: 'List Patient',
        email: 'patient-card-list@example.test',
        phone: '01012345678',
        gender: 'male',
        passwordHash: 'test',
        emailVerifiedAt: new Date(),
      })
      .returning();
    const auth =
      'Bearer ' +
      (
        await app
          .get(SessionsService)
          .start(db, { id: user.id, emailVerified: true })
      ).accessToken;

    const empty = await cards(auth).expect(200);
    expect(empty.body).toEqual({
      code: 'CARDS_LISTED',
      message: 'Your saved cards',
      data: { cards: [], selectedCardId: null },
    });
    expect(empty.headers['cache-control']).toBe('no-store');

    const older = await savedCardId(auth, 'visa');
    const newer = await savedCardId(auth, 'mastercard');
    // A card saved earlier that has expired since (Stripe refuses expired cards
    // at Add, so put it in the database directly). It is the newest row.
    const [expired] = await db
      .insert(paymentCards)
      .values({
        userId: user.id,
        providerRef: newCard('old'),
        brand: 'visa',
        last4: '1111',
        holderName: 'List Patient',
        expiryMonth: 1,
        expiryYear: 2021,
        createdAt: sql`now() + interval '1 minute'`,
      })
      .returning();

    const list = await cards(auth).expect(200);
    expect(list.body.data.cards.map((card: { id: string }) => card.id)).toEqual(
      [expired.id, newer, older],
    );
    expect(list.body.data.cards[0]).toMatchObject({
      expired: true,
      expiry: '01/21',
    });
    expect(list.body.data.selectedCardId).toBe(newer);
  });
});

describe('the selected card', () => {
  it('moves to the next card when the selected one is deleted', async () => {
    const auth = await newPatient('patient-card-selected@example.test');
    const older = await savedCardId(auth, 'visa');
    const newer = await savedCardId(auth, 'mastercard');
    const selected = async () =>
      (await cards(auth).expect(200)).body.data.selectedCardId as string | null;

    expect(await selected()).toBe(newer);
    await deleteCard(auth, newer).expect(204);
    expect(await selected()).toBe(older);
    await deleteCard(auth, older).expect(204);
    expect(await selected()).toBeNull();
  });
});

describe('Edit card', () => {
  it('changes the name and expiry date without the card number', async () => {
    const cardId = await savedCardId(authA);
    const response = await editCard(authA, cardId, {
      holderName: 'Ahmed M. Ali',
      expiry: `03/${yy(nextYear + 2)}`,
    }).expect(200);

    expect(response.body.code).toBe('CARD_UPDATED');
    expect(response.body.data).toMatchObject({
      id: cardId,
      holderName: 'Ahmed M. Ali',
      expiry: `03/${yy(nextYear + 2)}`,
      expiryMonth: 3,
      expiryYear: nextYear + 2,
      last4: '4242',
    });
    expect(stripe.updates.at(-1)?.changes).toEqual({
      holderName: 'Ahmed M. Ali',
      expiryMonth: 3,
      expiryYear: nextYear + 2,
    });
  });

  it('changes only what was sent', async () => {
    const cardId = await savedCardId(authA);
    const response = await editCard(authA, cardId, {
      holderName: 'Sara Hassan',
    }).expect(200);
    expect(response.body.data).toMatchObject({
      holderName: 'Sara Hassan',
      expiry: `12/${yy(nextYear)}`,
    });
  });

  it('refuses a card number, a past or malformed date, and an empty edit', async () => {
    const cardId = await savedCardId(authA);
    const cases = [
      { cardNumber: '4242424242424242' },
      { last4: '9999' },
      { expiry: '01/20' },
      { expiry: '13/30' },
      { expiry: '1/30' },
      {},
    ];
    for (const body of cases) {
      const response = await editCard(authA, cardId, body).expect(400);
      expect(response.body.code).toBe('VALIDATION_FAILED');
      expect(response.text).not.toContain('4242424242424242');
    }

    const [row] = await db
      .select()
      .from(paymentCards)
      .where(eq(paymentCards.id, cardId));
    expect(row).toMatchObject({ last4: '4242', expiryMonth: 12 });
  });
});

describe('Edit card: more cases', () => {
  it('answers 404 for a card that does not exist, and so does delete', async () => {
    const edit = await editCard(authA, randomUUID(), {
      holderName: 'Ahmed Mohamed',
    }).expect(404);
    expect(edit.body.code).toBe('CARD_NOT_FOUND');
    const remove = await deleteCard(authA, randomUUID()).expect(404);
    expect(remove.body.code).toBe('CARD_NOT_FOUND');
  });

  it('accepts a card that ends this month and refuses one that ended last month', async () => {
    const cardId = await savedCardId(authA);
    const mmYY = (day: string) => `${day.slice(5, 7)}/${day.slice(2, 4)}`;
    const today = cairoDay(new Date());
    const lastMonth = offsetDay(`${today.slice(0, 7)}-01`, -1);

    const response = await editCard(authA, cardId, {
      expiry: mmYY(today),
    }).expect(200);
    expect(response.body.data).toMatchObject({
      expiry: mmYY(today),
      expired: false,
    });

    const refused = await editCard(authA, cardId, {
      expiry: mmYY(lastMonth),
    }).expect(400);
    expect(refused.body.errors[0].field).toBe('expiry');
  });

  it('changes nothing when Stripe is down', async () => {
    const cardId = await savedCardId(authA);
    jest
      .spyOn(stripe, 'updateCard')
      .mockRejectedValueOnce(PaymentErrors.providerUnavailable());

    await editCard(authA, cardId, { holderName: 'New Name' }).expect(503);
    const [row] = await db
      .select()
      .from(paymentCards)
      .where(eq(paymentCards.id, cardId));
    expect(row.holderName).toBe('Ahmed Mohamed');
  });
});

describe('Delete card', () => {
  it('removes the card from the list and from Stripe, but keeps it for past payments', async () => {
    const cardId = await savedCardId(authA);
    const [{ providerRef }] = await db
      .select()
      .from(paymentCards)
      .where(eq(paymentCards.id, cardId));

    await deleteCard(authA, cardId).expect(204);

    const list = await cards(authA).expect(200);
    expect(
      list.body.data.cards.map((card: { id: string }) => card.id),
    ).not.toContain(cardId);
    expect(stripe.detached).toContain(providerRef);

    // The row is still there for the payment history (BOOK-4).
    const [row] = await db
      .select()
      .from(paymentCards)
      .where(eq(paymentCards.id, cardId));
    expect(row).toMatchObject({ last4: '4242', brand: 'visa' });
    expect(row.deletedAt).toBeInstanceOf(Date);

    // Gone for every action now, and Stripe is not asked to change it.
    await deleteCard(authA, cardId).expect(404);
    await editCard(authA, cardId, { holderName: 'New Name' }).expect(404);
    expect(stripe.updates.some((update) => update.ref === providerRef)).toBe(
      false,
    );
    await expect(
      app.get(PaymentMethodsService).cardForPayment(userA, cardId),
    ).rejects.toMatchObject({ response: { code: 'CARD_NOT_FOUND' } });
  });

  it('still deletes the card when Stripe is down', async () => {
    const cardId = await savedCardId(authA);
    stripe.detachFails = true;
    try {
      await deleteCard(authA, cardId).expect(204);
    } finally {
      stripe.detachFails = false;
    }
    const list = await cards(authA).expect(200);
    expect(
      list.body.data.cards.map((card: { id: string }) => card.id),
    ).not.toContain(cardId);
  });

  it('deletes once when two devices delete at the same time', async () => {
    const cardId = await savedCardId(authA);
    const detachedBefore = stripe.detached.length;
    const [one, two] = await Promise.all([
      deleteCard(authA, cardId),
      deleteCard(authA, cardId),
    ]);
    expect([one.status, two.status].sort()).toEqual([204, 404]);
    expect(stripe.detached.length).toBe(detachedBefore + 1);
  });
});

describe("another user's card", () => {
  it('is hidden: 404 for view, edit, delete and pay', async () => {
    const cardId = await savedCardId(authA);

    const listB = await cards(authB).expect(200);
    expect(
      listB.body.data.cards.map((card: { id: string }) => card.id),
    ).not.toContain(cardId);

    const edit = await editCard(authB, cardId, { holderName: 'Thief' }).expect(
      404,
    );
    expect(edit.body.code).toBe('CARD_NOT_FOUND');
    await deleteCard(authB, cardId).expect(404);

    const payment = app.get(PaymentMethodsService);
    await expect(payment.cardForPayment(userB, cardId)).rejects.toMatchObject({
      response: { code: 'CARD_NOT_FOUND' },
    });

    const [row] = await db
      .select()
      .from(paymentCards)
      .where(eq(paymentCards.id, cardId));
    expect(row.holderName).toBe('Ahmed Mohamed');
    expect(row.deletedAt).toBeNull();
  });

  it('cannot be added to another account with its Stripe id', async () => {
    const token = newCard('visa');
    await addCard(authA, {
      paymentMethodId: token,
      holderName: 'Ahmed Mohamed',
    }).expect(201);
    const response = await addCard(authB, {
      paymentMethodId: token,
      holderName: 'Someone Else',
    }).expect(400);
    expect(response.body.code).toBe('CARD_NOT_ACCEPTED');
    const rowsB = await db
      .select()
      .from(paymentCards)
      .where(
        and(
          eq(paymentCards.userId, userB),
          eq(paymentCards.providerRef, token),
        ),
      );
    expect(rowsB).toHaveLength(0);
  });

  it('answers 400 for a card id that is not a UUID', async () => {
    await editCard(authA, 'not-a-uuid', { holderName: 'Ahmed' }).expect(400);
    await deleteCard(authA, 'not-a-uuid').expect(400);
  });
});

describe('paying with a saved card (for BOOK-4)', () => {
  it('gives checkout the Stripe ids of a valid card, and refuses an expired one', async () => {
    const payment = app.get(PaymentMethodsService);
    const cardId = await savedCardId(authA);
    await expect(payment.cardForPayment(userA, cardId)).resolves.toMatchObject({
      cardId,
      providerRef: expect.stringMatching(/^pm_visa_/),
      customerRef: `cus_${userA}`,
      last4: '4242',
    });

    const [expired] = await db
      .insert(paymentCards)
      .values({
        userId: userA,
        providerRef: newCard('old'),
        brand: 'visa',
        last4: '2222',
        holderName: 'Ahmed Mohamed',
        expiryMonth: 11,
        expiryYear: 2025,
      })
      .returning();
    await expect(
      payment.cardForPayment(userA, expired.id),
    ).rejects.toMatchObject({
      response: { code: 'CARD_EXPIRED' },
    });
  });
});

describe('price summary on the Payment Method screen', () => {
  const summary = (auth: string, holdId: string) =>
    api()
      .get(`/api/payment/holds/${holdId}/summary`)
      .set('authorization', auth);

  it('shows the fee locked on the hold, even after the clinic raises its price', async () => {
    await db
      .update(doctorClinics)
      .set({ feePiastres: 35000 })
      .where(
        and(
          eq(doctorClinics.doctorId, doctorId),
          eq(doctorClinics.clinicId, clinicId),
        ),
      );

    const response = await summary(authA, holdA).expect(200);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.body.code).toBe('PRICE_SUMMARY');
    expect(response.body.data).toEqual({
      holdId: holdA,
      expiresAt: expect.any(String),
      currency: 'EGP',
      bookingPricePiastres: 20000,
      totalPiastres: 20000,
      bookingPrice: '200.00',
      total: '200.00',
    });
  });

  it("hides another user's hold and refuses an expired one", async () => {
    const other = await summary(authB, holdA).expect(404);
    expect(other.body.code).toBe('HOLD_NOT_FOUND');

    const expired = await summary(authA, expiredHoldA).expect(409);
    expect(expired.body.code).toBe('HOLD_EXPIRED');
  });

  it('answers 400 for a wrong id and 404 for a hold that does not exist', async () => {
    await summary(authA, 'not-a-uuid').expect(400);
    const unknown = await summary(authA, randomUUID()).expect(404);
    expect(unknown.body.code).toBe('HOLD_NOT_FOUND');
  });

  it('writes piasters as pounds, and has no price after the hold is released', async () => {
    const [slot] = await db
      .insert(slots)
      .values({
        doctorId,
        clinicId,
        startsAt: sql`now() + interval '2 days'`,
        endsAt: sql`now() + interval '2 days 30 minutes'`,
      })
      .returning();
    const [hold] = await db
      .insert(slotHolds)
      .values({
        slotId: slot.id,
        userId: userA,
        feePiastres: 35005,
        expiresAt: sql`now() + interval '10 minutes'`,
      })
      .returning();

    const response = await summary(authA, hold.id).expect(200);
    expect(response.body.data).toMatchObject({
      totalPiastres: 35005,
      bookingPrice: '350.05',
      total: '350.05',
    });

    await api()
      .delete(`/api/booking/holds/${hold.id}`)
      .set('authorization', authA)
      .expect(204);
    const released = await summary(authA, hold.id).expect(409);
    expect(released.body.code).toBe('HOLD_EXPIRED');
  });
});
