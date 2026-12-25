/**
 * The Confirm button: checkout, payment and booking confirmation (BOOK-4).
 * Stripe is a fake (support/fake-payment-provider.ts); the database is real.
 *
 * Every test makes its own patient, doctor and slot, so the order doesn't matter.
 */
import './support/test-env';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import type { App } from 'supertest/types';
import { AppModule } from '../src/app.module';
import { createEvent, EventBus } from '../src/common/events/event-bus';
import { OutboxService } from '../src/common/events/outbox';
import { type Database, DRIZZLE } from '../src/database/database.module';
import {
  appointmentReminders,
  appointments,
  clinics,
  doctorClinics,
  doctors,
  notifications,
  outboxEvents,
  payments,
  slotHolds,
  slots,
  specialties,
  users,
} from '../src/database/schema';
import { MailService, type MailMessage } from '../src/mail/mail.module';
import { SessionsService } from '../src/modules/auth/sessions.service';
import { RemindersService } from '../src/modules/booking/reminders.service';
import { CardProvider } from '../src/modules/payment/card-provider';
import { PaymentProvider } from '../src/modules/payment/payment-provider';
import { PaymentReconciler } from '../src/modules/payment/payment-reconciler.service';
import { REDIS } from '../src/redis/redis.module';
import { FakeCardProvider } from './support/fake-card-provider';
import { FakePaymentProvider } from './support/fake-payment-provider';
import { FakeRedis } from './support/fake-redis';
import { dropTestDatabase, resetTestDatabase } from './support/test-database';

const FEE = 30000; // 300 EGP in piasters

class FakeMail {
  sent: MailMessage[] = [];
  failures = 0; // how many of the next emails fail

  send(message: MailMessage): Promise<void> {
    if (this.failures > 0) {
      this.failures--;
      return Promise.reject(new Error('The mail server is down'));
    }
    this.sent.push(message);
    return Promise.resolve();
  }

  to(email: string) {
    return this.sent.filter((message) => message.to === email);
  }
}

let app: INestApplication<App>;
let db: Database;
let specialtyId: string;
const stripe = new FakePaymentProvider();
const mail = new FakeMail();

// ---------- Small helpers ----------

type Patient = { id: string; email: string; auth: string };
type Visit = { doctorId: string; clinicId: string; slotId: string };
type Reservation = Visit & { patient: Patient; holdId: string };
type DoneScreen = {
  paymentId: string;
  appointment: { id: string };
};

let counter = 0;
const newCard = (kind: string) => `pm_${kind}_${++counter}`;
const newKey = (): string => randomUUID();
const api = () => request(app.getHttpServer());

async function newPatient(emailVerified = true): Promise<Patient> {
  const email = `patient-${++counter}@example.test`;
  const [user] = await db
    .insert(users)
    .values({
      name: 'Sara Ali',
      email,
      phone: '01012345678',
      gender: 'female',
      passwordHash: 'test',
      emailVerifiedAt: emailVerified ? new Date() : null,
    })
    .returning();
  const session = await app
    .get(SessionsService)
    .start(db, { id: user.id, emailVerified });
  return { id: user.id, email, auth: `Bearer ${session.accessToken}` };
}

/** A doctor with one free slot, `hours` from now (3 days if not given). */
async function newVisit(hours = 72): Promise<Visit> {
  const [doctor] = await db
    .insert(doctors)
    .values({ name: 'Ahmed Mohamed', specialtyId, verifiedAt: new Date() })
    .returning();
  const [clinic] = await db
    .insert(clinics)
    .values({ name: 'Maadi Clinic' })
    .returning();
  const listing = { doctorId: doctor.id, clinicId: clinic.id };
  await db.insert(doctorClinics).values({ ...listing, feePiastres: FEE });
  const startsAt = sql`date_trunc('minute', now()) + ${hours} * interval '1 hour'`;
  const [slot] = await db
    .insert(slots)
    .values({
      ...listing,
      startsAt,
      endsAt: sql`${startsAt} + interval '30 minutes'`,
    })
    .returning();
  return { ...listing, slotId: slot.id };
}

const reserve = (patient: Patient, slotId: string) =>
  api()
    .post('/api/booking/holds')
    .set('authorization', patient.auth)
    .send({ slotId, expectedFeePiastres: FEE });

/** A patient who tapped "Appointment Now" and is on the Payment Method screen. */
async function newReservation(hours?: number): Promise<Reservation> {
  const patient = await newPatient();
  const visit = await newVisit(hours);
  const response = await reserve(patient, visit.slotId).expect(201);
  return { ...visit, patient, holdId: (response.body as { id: string }).id };
}

const pay = (patient: Patient, body: object, key = newKey()) =>
  api()
    .post('/api/payment/checkout')
    .set('authorization', patient.auth)
    .set('idempotency-key', key)
    .send(body);

const finish = (patient: Patient, paymentId: string) =>
  api()
    .post(`/api/payment/checkout/${paymentId}/finish`)
    .set('authorization', patient.auth);

const webhook = (payment: string | null, signature = 'good') =>
  api()
    .post('/api/payment/stripe/webhook')
    .set('stripe-signature', signature)
    .send({ payment });

const appointmentsOf = (patient: Patient) =>
  db.select().from(appointments).where(eq(appointments.userId, patient.id));
const notificationsOf = (patient: Patient) =>
  db.select().from(notifications).where(eq(notifications.userId, patient.id));

async function paymentOf(holdId: string) {
  const [row] = await db
    .select()
    .from(payments)
    .where(eq(payments.holdId, holdId));
  return row;
}

async function holdOf(holdId: string) {
  const [row] = await db
    .select()
    .from(slotHolds)
    .where(eq(slotHolds.id, holdId));
  return row;
}

/** Pretends that the hold ended a minute ago. */
async function endHold(holdId: string) {
  await db
    .update(slotHolds)
    .set({
      createdAt: sql`now() - interval '20 minutes'`,
      expiresAt: sql`now() - interval '1 minute'`,
    })
    .where(eq(slotHolds.id, holdId));
}

/** Pretends that nobody touched the payment for 2 minutes, then runs the job. */
async function reconcile(holdId: string) {
  await db
    .update(payments)
    .set({ updatedAt: sql`now() - interval '2 minutes'` })
    .where(eq(payments.holdId, holdId));
  await app.get(PaymentReconciler).run();
}

async function waitFor(ready: () => Promise<boolean> | boolean) {
  const deadline = Date.now() + 10_000;
  while (!(await ready())) {
    if (Date.now() > deadline) throw new Error('Waited too long');
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

/** Delivers the waiting events and waits until every consumer is done. */
async function deliverEvents() {
  await app.get(OutboxService).deliverDue();
  await waitFor(async () => {
    const waiting = await db
      .select({ id: outboxEvents.id })
      .from(outboxEvents)
      .where(isNull(outboxEvents.deliveredAt));
    return waiting.length === 0;
  });
}

// ---------- Start and stop the app ----------

beforeAll(async () => {
  await resetTestDatabase();
  const module = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(REDIS)
    .useValue(new FakeRedis())
    .overrideProvider(CardProvider)
    .useValue(new FakeCardProvider())
    .overrideProvider(PaymentProvider)
    .useValue(stripe)
    .overrideProvider(MailService)
    .useValue(mail)
    .compile();
  app = module.createNestApplication({ rawBody: true, logger: false });
  await app.init();
  db = app.get<Database>(DRIZZLE);
  const [specialty] = await db
    .insert(specialties)
    .values({ name: 'Cardiology' })
    .returning();
  specialtyId = specialty.id;
});

afterEach(() => {
  stripe.down = false;
  stripe.refundsFail = false;
  stripe.beforeAnswer = undefined;
  mail.failures = 0;
});

afterAll(async () => {
  await app?.close();
  await dropTestDatabase();
});

// ---------- The tests ----------

describe('who can pay', () => {
  it.each([
    '/api/payment/checkout',
    `/api/payment/checkout/${randomUUID()}/finish`,
  ])(
    '%s: 401 for a guest, 403 when the email is not verified',
    async (path) => {
      const guest = await api().post(path).expect(401);
      expect(guest.body.code).toBe('UNAUTHENTICATED');
      const { auth } = await newPatient(false);
      const unverified = await api()
        .post(path)
        .set('authorization', auth)
        .expect(403);
      expect(unverified.body.code).toBe('EMAIL_NOT_VERIFIED');
    },
  );

  it("refuses another patient's reservation and another patient's payment", async () => {
    const { patient, holdId } = await newReservation();
    const other = await newPatient();
    const card = newCard('visa');
    const refused = await pay(other, { holdId, paymentMethodId: card });
    expect(refused.status).toBe(404);
    expect(refused.body.code).toBe('HOLD_NOT_FOUND');
    expect(stripe.withCard(card)).toHaveLength(0);

    const paid = await pay(patient, {
      holdId,
      paymentMethodId: newCard('visa'),
    }).expect(200);
    const { paymentId } = (paid.body as { data: DoneScreen }).data;
    const response = await finish(other, paymentId).expect(404);
    expect(response.body.code).toBe('PAYMENT_NOT_FOUND');
  });
});

describe('what the app must send', () => {
  const holdId = randomUUID();
  const card = { paymentMethodId: 'pm_visa_1' };

  it.each([
    ['no card', { holdId }],
    ['two cards', { holdId, ...card, cardId: randomUUID() }],
    ['no reservation', card],
    ['a card number', { holdId, ...card, cardNumber: '4242424242424242' }],
    ['an amount', { holdId, ...card, amountPiastres: 1 }],
  ])('refuses %s', async (_name, body) => {
    const response = await pay(await newPatient(), body).expect(400);
    expect(response.body.code).toBe('VALIDATION_FAILED');
  });

  it.each([[undefined], ['with spaces'], ['x'.repeat(101)]])(
    'refuses the Idempotency-Key %s',
    async (key) => {
      const { auth } = await newPatient();
      const call = api()
        .post('/api/payment/checkout')
        .set('authorization', auth)
        .send({ holdId, ...card });
      if (key) call.set('idempotency-key', key);
      const response = await call.expect(400);
      expect(response.body.code).toBe('IDEMPOTENCY_KEY_REQUIRED');
    },
  );
});

describe('payment succeeds', () => {
  it('charges the fee once and shows the Done screen', async () => {
    const { patient, holdId, doctorId, clinicId } = await newReservation();
    const card = newCard('visa');
    const response = await pay(patient, {
      holdId,
      paymentMethodId: card,
    }).expect(200);

    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.body).toMatchObject({
      code: 'APPOINTMENT_BOOKED',
      message: 'Your appointment has been booked successfully',
      data: {
        appointment: {
          status: 'confirmed',
          doctor: { id: doctorId, name: 'Ahmed Mohamed' },
          clinic: { id: clinicId, name: 'Maadi Clinic' },
        },
        // For example "On Tuesday, July 30 at 3:00 PM with Dr. Ahmed Mohamed".
        summary: expect.stringMatching(
          /^On [A-Z][a-z]+day, [A-Z][a-z]+ \d{1,2} at \d{1,2}:\d{2} [AP]M with Dr\. Ahmed Mohamed$/,
        ),
        reminder: expect.stringContaining('arrive 15 minutes before'),
        receipt: {
          totalPiastres: FEE,
          card: { brand: 'visa', last4: '4242' },
        },
      },
    });
    // Amounts are in piasters only.
    expect(response.body.data.receipt).not.toHaveProperty('total');
    // Ids of Stripe and the patient's email stay on the server.
    expect(JSON.stringify(response.body)).not.toMatch(/pi_|pm_|@example/);

    expect(stripe.withCard(card)).toMatchObject([
      { state: 'paid', amountPiastres: FEE, refunds: 0 },
    ]);
    expect(await appointmentsOf(patient)).toMatchObject([
      { status: 'confirmed', doctorId, clinicId },
    ]);
    expect(await holdOf(holdId)).toMatchObject({ closeReason: 'consumed' });
  });

  it('shows the appointment on Home at once, and nobody else can take the slot', async () => {
    const { patient, holdId, doctorId, slotId } = await newReservation();
    await pay(patient, { holdId, paymentMethodId: newCard('visa') }).expect(
      200,
    );

    const home = await api()
      .get('/api/catalog/home')
      .set('authorization', patient.auth)
      .expect(200);
    expect(home.body.upcomingAppointment).toMatchObject({ doctorId });

    const other = await reserve(await newPatient(), slotId).expect(409);
    expect(other.body.code).toBe('SLOT_UNAVAILABLE');
  });

  it('charges the price locked on the reservation, not the new one', async () => {
    const { patient, holdId, doctorId } = await newReservation();
    await db
      .update(doctorClinics)
      .set({ feePiastres: FEE * 2 })
      .where(eq(doctorClinics.doctorId, doctorId));
    const card = newCard('visa');
    await pay(patient, { holdId, paymentMethodId: card }).expect(200);
    expect(stripe.withCard(card)[0].amountPiastres).toBe(FEE);
  });
});

describe('the card', () => {
  const saveCard = async (patient: Patient, kind: string) => {
    const paymentMethodId = newCard(kind);
    const response = await api()
      .post('/api/payment/cards')
      .set('authorization', patient.auth)
      .send({ paymentMethodId, holderName: 'Sara Ali' })
      .expect(201);
    const { id } = (response.body as { data: { id: string } }).data;
    return { cardId: id, paymentMethodId };
  };

  it('can be a saved card', async () => {
    const { patient, holdId } = await newReservation();
    const { cardId, paymentMethodId } = await saveCard(patient, 'visa');
    await pay(patient, { holdId, cardId }).expect(200);
    expect(stripe.withCard(paymentMethodId)).toMatchObject([
      { customerRef: `cus_${patient.id}`, state: 'paid' },
    ]);
    expect(await paymentOf(holdId)).toMatchObject({ cardId });
  });

  it('is not saved when it was used for one payment only', async () => {
    const { patient, holdId } = await newReservation();
    await pay(patient, { holdId, paymentMethodId: newCard('visa') }).expect(
      200,
    );
    const list = await api()
      .get('/api/payment/cards')
      .set('authorization', patient.auth)
      .expect(200);
    expect(list.body.data.cards).toEqual([]);
  });

  it("can't be another patient's card, and the reservation stays", async () => {
    const { patient, holdId } = await newReservation();
    const { cardId } = await saveCard(await newPatient(), 'visa');
    const response = await pay(patient, { holdId, cardId }).expect(404);
    expect(response.body.code).toBe('CARD_NOT_FOUND');
    expect(await paymentOf(holdId)).toBeUndefined();
    // The patient can still pay with a card of their own.
    await pay(patient, { holdId, paymentMethodId: newCard('visa') }).expect(
      200,
    );
  });
});

describe('the reservation ended before Confirm', () => {
  it('charges nothing and says that the reservation ended', async () => {
    const { patient, holdId } = await newReservation();
    await endHold(holdId);
    const card = newCard('visa');
    const response = await pay(patient, { holdId, paymentMethodId: card });
    expect(response.status).toBe(409);
    expect(response.body.code).toBe('HOLD_EXPIRED');
    expect(stripe.withCard(card)).toHaveLength(0);
    expect(await appointmentsOf(patient)).toHaveLength(0);
  });

  it('gives a payment that starts in the last seconds enough time to finish', async () => {
    const { patient, holdId } = await newReservation();
    await db
      .update(slotHolds)
      .set({ expiresAt: sql`now() + interval '2 seconds'` })
      .where(eq(slotHolds.id, holdId));
    let secondsLeft = 0;
    stripe.beforeAnswer = async () => {
      const { expiresAt } = await holdOf(holdId);
      secondsLeft = (expiresAt.getTime() - Date.now()) / 1000;
    };
    await pay(patient, { holdId, paymentMethodId: newCard('visa') }).expect(
      200,
    );
    expect(secondsLeft).toBeGreaterThan(15);
  });
});

describe('never charged twice', () => {
  it.each([
    ['the same key', () => 'same-key'],
    ['a new key each time', newKey],
  ])('5 taps at the same moment with %s', async (_name, key) => {
    const { patient, holdId } = await newReservation();
    const card = newCard('visa');
    const body = { holdId, paymentMethodId: card };
    const answers = await Promise.all(
      Array.from({ length: 5 }, () => pay(patient, body, key())),
    );

    // One tap books. The others get the same answer, or "still processing".
    for (const { status, body: answer } of answers) {
      expect(status).toBe(200);
      expect(['APPOINTMENT_BOOKED', 'PAYMENT_PROCESSING']).toContain(
        answer.code,
      );
    }
    expect(stripe.withCard(card)).toHaveLength(1);
    expect(await appointmentsOf(patient)).toHaveLength(1);
  });

  it('gives the same answer again when the app retries later', async () => {
    const { patient, holdId } = await newReservation();
    const card = newCard('visa');
    const key = newKey();
    const body = { holdId, paymentMethodId: card };
    const first = await pay(patient, body, key).expect(200);
    const second = await pay(patient, body, key).expect(200);
    const otherKey = await pay(patient, body).expect(200);
    expect(second.body).toEqual(first.body);
    expect(otherKey.body).toEqual(first.body);
    expect(stripe.withCard(card)).toHaveLength(1);
  });

  it('refuses a key that was used for another reservation', async () => {
    const { patient, holdId } = await newReservation();
    const key = newKey();
    await pay(patient, { holdId, paymentMethodId: newCard('visa') }, key);
    const visit = await newVisit(80);
    const hold = await reserve(patient, visit.slotId).expect(201);
    const card = newCard('visa');
    const response = await pay(
      patient,
      { holdId: (hold.body as { id: string }).id, paymentMethodId: card },
      key,
    ).expect(409);
    expect(response.body.code).toBe('IDEMPOTENCY_KEY_REUSED');
    expect(stripe.withCard(card)).toHaveLength(0);
  });

  it('two patients can use the same key', async () => {
    const [a, b] = [await newReservation(), await newReservation(90)];
    const key = newKey();
    for (const { patient, holdId } of [a, b]) {
      const body = { holdId, paymentMethodId: newCard('visa') };
      await pay(patient, body, key).expect(200);
      expect(await appointmentsOf(patient)).toHaveLength(1);
    }
  });
});

describe('payment fails', () => {
  it.each(['declined', 'refused'])(
    '%s card: the Failed screen, no appointment, and the slot is free at once',
    async (kind) => {
      const { patient, holdId, slotId } = await newReservation();
      const card = newCard(kind);
      const key = newKey();
      const body = { holdId, paymentMethodId: card };
      const response = await pay(patient, body, key).expect(402);
      expect(response.body).toMatchObject({
        code: 'PAYMENT_DECLINED',
        message:
          "Payment Failed, We couldn't process your payment. Please check your card details",
      });
      // The bank's reason is not for the screen.
      expect(JSON.stringify(response.body)).not.toContain('insufficient_funds');
      expect(await appointmentsOf(patient)).toHaveLength(0);
      expect((await paymentOf(holdId)).status).toBe('failed');

      // Another patient takes the slot right away.
      await reserve(await newPatient(), slotId).expect(201);

      // The same request again gives the same answer; a new key says what to do.
      await pay(patient, body, key).expect(402);
      const newTry = await pay(patient, body).expect(409);
      expect(newTry.body.code).toBe('HOLD_EXPIRED');
      expect(stripe.withCard(card).length).toBeLessThanOrEqual(1);
    },
  );

  it('closes a declined payment at Stripe, so it can never be paid later', async () => {
    const { patient, holdId } = await newReservation();
    const card = newCard('declined');
    await pay(patient, { holdId, paymentMethodId: card }).expect(402);
    expect(stripe.withCard(card)[0].state).toBe('cancelled');
  });

  it('Try Again: the patient takes the slot again and pays with another card', async () => {
    const { patient, holdId, slotId } = await newReservation();
    await pay(patient, { holdId, paymentMethodId: newCard('declined') });
    const again = await reserve(patient, slotId).expect(201);
    const response = await pay(patient, {
      holdId: (again.body as { id: string }).id,
      paymentMethodId: newCard('visa'),
    }).expect(200);
    expect(response.body.code).toBe('APPOINTMENT_BOOKED');
  });

  it('Stripe is down before the payment starts: 503, nothing charged, slot free', async () => {
    const { patient, holdId, slotId } = await newReservation();
    stripe.down = true;
    const response = await pay(patient, {
      holdId,
      paymentMethodId: newCard('visa'),
    }).expect(503);
    expect(response.body.code).toBe('PAYMENT_PROVIDER_UNAVAILABLE');
    await reserve(await newPatient(), slotId).expect(201);
  });
});

describe('charged, but something went wrong before the booking was saved', () => {
  it('a retry with the same key finds the payment and books', async () => {
    const { patient, holdId } = await newReservation();
    const card = newCard('lost');
    const key = newKey();
    const body = { holdId, paymentMethodId: card };
    const first = await pay(patient, body, key).expect(200);
    expect(first.body.code).toBe('PAYMENT_PROCESSING');
    expect(await appointmentsOf(patient)).toHaveLength(0);

    const second = await pay(patient, body, key).expect(200);
    expect(second.body.code).toBe('APPOINTMENT_BOOKED');
    expect(stripe.withCard(card)).toHaveLength(1);
    expect(await appointmentsOf(patient)).toHaveLength(1);
  });

  it('the job books it when the patient never comes back, even after the hold ended', async () => {
    const { patient, holdId } = await newReservation();
    await pay(patient, { holdId, paymentMethodId: newCard('lost') });
    await endHold(holdId);
    await reconcile(holdId);
    expect(await appointmentsOf(patient)).toHaveLength(1);
    expect((await paymentOf(holdId)).status).toBe('succeeded');
  });

  it('leaves a payment alone in its first minute: a request may still be busy', async () => {
    const { patient, holdId } = await newReservation();
    await pay(patient, { holdId, paymentMethodId: newCard('lost') });
    await app.get(PaymentReconciler).run();
    expect((await paymentOf(holdId)).status).toBe('processing');
  });

  it('two copies of the job at the same moment book only once', async () => {
    const { patient, holdId } = await newReservation();
    await pay(patient, { holdId, paymentMethodId: newCard('lost') });
    await Promise.all([reconcile(holdId), reconcile(holdId)]);
    expect(await appointmentsOf(patient)).toHaveLength(1);
  });

  it('gives the money back when someone else has the slot by then', async () => {
    const { patient, holdId, slotId } = await newReservation();
    const card = newCard('lost');
    const first = await pay(patient, { holdId, paymentMethodId: card });
    const { paymentId } = (first.body as { data: DoneScreen }).data;
    await endHold(holdId);
    await reserve(await newPatient(), slotId).expect(201);
    await reconcile(holdId);

    expect(stripe.withCard(card)[0].refunds).toBe(1);
    expect(await appointmentsOf(patient)).toHaveLength(0);
    const answer = await finish(patient, paymentId).expect(409);
    expect(answer.body.code).toBe('PAYMENT_REFUNDED');

    await deliverEvents();
    const [notification] = await notificationsOf(patient);
    expect(notification).toMatchObject({ type: 'payment.refunded' });
    expect(notification.body).toContain('EGP 300.00');
  });

  it('gives the money back when the doctor stops working during the payment', async () => {
    const { patient, holdId, doctorId } = await newReservation();
    const card = newCard('visa');
    stripe.beforeAnswer = async () => {
      await db
        .update(doctors)
        .set({ active: false })
        .where(eq(doctors.id, doctorId));
    };
    const response = await pay(patient, { holdId, paymentMethodId: card });
    expect(response.status).toBe(409);
    expect(response.body.code).toBe('PAYMENT_REFUNDED');
    expect(stripe.withCard(card)[0].refunds).toBe(1);
    expect(await appointmentsOf(patient)).toHaveLength(0);
  });

  it('tries a refund again when Stripe could not do it the first time', async () => {
    const { patient, holdId, doctorId } = await newReservation();
    const card = newCard('visa');
    stripe.refundsFail = true;
    stripe.beforeAnswer = async () => {
      await db
        .update(doctors)
        .set({ active: false })
        .where(eq(doctors.id, doctorId));
    };
    await pay(patient, { holdId, paymentMethodId: card }).expect(409);
    expect((await paymentOf(holdId)).status).toBe('refunding');

    stripe.refundsFail = false;
    await reconcile(holdId);
    expect((await paymentOf(holdId)).status).toBe('refunded');
    expect(stripe.withCard(card)[0].refunds).toBe(1);
  });

  it('fails a payment that stopped before Stripe knew about it', async () => {
    const { patient, holdId, slotId } = await newReservation();
    await db.insert(payments).values({
      userId: patient.id,
      holdId,
      idempotencyKey: newKey(),
      amountPiastres: FEE,
    });
    await reconcile(holdId);
    expect((await paymentOf(holdId)).status).toBe('failed');
    await reserve(await newPatient(), slotId).expect(201);
  });
});

describe('the bank asks the patient to confirm (3-D Secure)', () => {
  async function start() {
    const reservation = await newReservation();
    const card = newCard('3ds');
    const before = await holdOf(reservation.holdId);
    const response = await pay(reservation.patient, {
      holdId: reservation.holdId,
      paymentMethodId: card,
    }).expect(200);
    const { paymentId } = (response.body as { data: DoneScreen }).data;
    const ref = stripe.refOf(card);
    return { ...reservation, card, before, response, paymentId, ref };
  }

  it('sends the secret for the bank screen and adds 5 minutes, only once', async () => {
    const { patient, holdId, before, response, paymentId, ref } = await start();
    expect(response.body).toMatchObject({
      code: 'PAYMENT_ACTION_REQUIRED',
      data: { paymentId, clientSecret: `${ref}_secret` },
    });
    expect(await appointmentsOf(patient)).toHaveLength(0);

    // Asking again before the patient confirmed: still waiting, no extra time.
    const again = await finish(patient, paymentId).expect(200);
    expect(again.body).toEqual(response.body);
    const after = await holdOf(holdId);
    const added = after.expiresAt.getTime() - before.expiresAt.getTime();
    expect(added).toBe(5 * 60_000);
  });

  it('books after the patient confirmed', async () => {
    const { patient, paymentId, ref } = await start();
    stripe.approve(ref);
    const response = await finish(patient, paymentId).expect(200);
    expect(response.body.code).toBe('APPOINTMENT_BOOKED');
    await finish(patient, paymentId).expect(200); // safe to repeat
    expect(await appointmentsOf(patient)).toHaveLength(1);
  });

  it('shows the Failed screen when the bank says no', async () => {
    const { patient, slotId, paymentId, ref } = await start();
    stripe.reject(ref);
    const response = await finish(patient, paymentId).expect(402);
    expect(response.body.code).toBe('PAYMENT_DECLINED');
    await reserve(await newPatient(), slotId).expect(201);
  });

  it('is cancelled when the patient leaves and the time is over', async () => {
    const { patient, holdId, card, ref } = await start();
    await reconcile(holdId); // still in time: nothing happens
    expect((await paymentOf(holdId)).status).toBe('requires_action');

    await endHold(holdId);
    await reconcile(holdId);
    expect((await paymentOf(holdId)).status).toBe('failed');
    stripe.approve(ref); // too late: the bank screen can't charge the card any more
    expect(stripe.withCard(card)[0].state).toBe('cancelled');
    expect(await appointmentsOf(patient)).toHaveLength(0);
  });
});

describe('the Stripe webhook', () => {
  it('refuses a call without a good signature', async () => {
    const wrong = await webhook('pi_1', 'wrong').expect(400);
    expect(wrong.body.code).toBe('INVALID_WEBHOOK_SIGNATURE');
    await api().post('/api/payment/stripe/webhook').send({}).expect(400);
  });

  it('ignores payments we do not know, and other kinds of events', async () => {
    await webhook('pi_unknown').expect(200, { received: true });
    await webhook(null).expect(200, { received: true });
  });

  it('can come before our own answer, and twice: one appointment', async () => {
    const { patient, holdId } = await newReservation();
    stripe.beforeAnswer = async (ref) => {
      await Promise.all([webhook(ref).expect(200), webhook(ref).expect(200)]);
    };
    const response = await pay(patient, {
      holdId,
      paymentMethodId: newCard('visa'),
    }).expect(200);
    expect(response.body.code).toBe('APPOINTMENT_BOOKED');
    expect(await appointmentsOf(patient)).toHaveLength(1);
  });

  it('books when the app was closed after the bank screen', async () => {
    const { patient, holdId } = await newReservation();
    const card = newCard('3ds');
    await pay(patient, { holdId, paymentMethodId: card }).expect(200);
    const ref = stripe.refOf(card);
    stripe.approve(ref);
    await webhook(ref).expect(200);
    await webhook(ref).expect(200);
    expect(await appointmentsOf(patient)).toHaveLength(1);
  });

  it('answers with an error when Stripe is down, so Stripe sends it again', async () => {
    const { patient, holdId } = await newReservation();
    const card = newCard('lost');
    await pay(patient, { holdId, paymentMethodId: card }).expect(200);
    stripe.down = true;
    await webhook(stripe.refOf(card)).expect(503);
    stripe.down = false;
    await webhook(stripe.refOf(card)).expect(200);
    expect(await appointmentsOf(patient)).toHaveLength(1);
  });
});

describe('after the booking', () => {
  async function book(hours?: number) {
    const reservation = await newReservation(hours);
    await pay(reservation.patient, {
      holdId: reservation.holdId,
      paymentMethodId: newCard('visa'),
    }).expect(200);
    const [appointment] = await appointmentsOf(reservation.patient);
    return { ...reservation, appointment };
  }

  const reminderOf = async (appointmentId: string) => {
    const [reminder] = await db
      .select()
      .from(appointmentReminders)
      .where(eq(appointmentReminders.appointmentId, appointmentId));
    return reminder;
  };

  const change = (
    patient: Patient,
    id: string,
    what: 'cancel' | 'reschedule',
  ) =>
    api()
      .post(`/api/appointments/${id}/${what}`)
      .set('authorization', patient.auth);

  it('gives the whole price back when the patient cancels in time', async () => {
    const { patient, appointment } = await book();
    const response = await change(patient, appointment.id, 'cancel').expect(
      200,
    );
    expect(response.body.data.refund).toMatchObject({ amountPiastres: FEE });
  });

  it('makes one notification, sends one email and schedules one reminder', async () => {
    const { patient, appointment } = await book();
    await deliverEvents();

    const [notification, ...others] = await notificationsOf(patient);
    expect(others).toHaveLength(0);
    expect(notification).toMatchObject({
      type: 'appointment.booked',
      title: 'Appointment booked',
      appointmentId: appointment.id,
      readAt: null,
    });
    expect(notification.body).toContain('Dr. Ahmed Mohamed');
    expect(notification.body).toContain('arrive 15 minutes before');

    const [email, ...moreEmails] = mail.to(patient.email);
    expect(moreEmails).toHaveLength(0);
    expect(email.subject).toBe('Your DOCURA appointment is booked');
    expect(email.text).toContain('arrive 15 minutes before');

    const { remindAt } = await reminderOf(appointment.id);
    const hoursBefore =
      (appointment.startsAt.getTime() - remindAt.getTime()) / 3_600_000;
    expect(hoursBefore).toBe(24);
  });

  it('does everything once, also when the same event comes twice', async () => {
    const { patient, appointment, doctorId, clinicId } = await book();
    await deliverEvents();
    const event = createEvent<string, object>('appointment.booked', {
      appointmentId: appointment.id,
      userId: patient.id,
      doctorId,
      clinicId,
      startsAt: appointment.startsAt.toISOString(),
      paymentId: randomUUID(),
    });
    const [{ eventId }] = await notificationsOf(patient);
    await app.get(EventBus).publishAndWait({ ...event, eventId: eventId! });
    expect(await notificationsOf(patient)).toHaveLength(1);
    expect(mail.to(patient.email)).toHaveLength(1);
  });

  it('keeps the booking when the mail server is down, and sends the email later', async () => {
    mail.failures = 1;
    const { patient } = await book();
    await deliverEvents(); // the second try is 5 seconds later
    expect(await appointmentsOf(patient)).toHaveLength(1);
    expect(await notificationsOf(patient)).toHaveLength(1);
    expect(mail.to(patient.email)).toHaveLength(1);
  }, 15_000);

  it('saves no event when the booking itself is not saved', async () => {
    const { patient, holdId } = await newReservation();
    await pay(patient, { holdId, paymentMethodId: newCard('declined') });
    await deliverEvents();
    expect(await notificationsOf(patient)).toHaveLength(0);
    expect(mail.to(patient.email)).toHaveLength(0);
  });

  describe('the reminder', () => {
    async function makeDue(appointmentId: string) {
      await db
        .update(appointmentReminders)
        .set({ remindAt: sql`now() - interval '1 minute'` })
        .where(eq(appointmentReminders.appointmentId, appointmentId));
    }
    const remindersFor = (patient: Patient) =>
      db
        .select()
        .from(notifications)
        .where(
          and(
            eq(notifications.userId, patient.id),
            eq(notifications.type, 'appointment.reminder_due'),
          ),
        );

    it('comes once, in the app and by email, also with two copies of the app', async () => {
      const { patient, appointment } = await book();
      await deliverEvents();
      const reminders = app.get(RemindersService);
      await reminders.sendDue();
      await deliverEvents();
      expect(await remindersFor(patient)).toHaveLength(0); // not yet

      await makeDue(appointment.id);
      await Promise.all([reminders.sendDue(), reminders.sendDue()]);
      await deliverEvents();
      expect(await remindersFor(patient)).toHaveLength(1);
      expect(mail.to(patient.email).map((email) => email.subject)).toEqual([
        'Your DOCURA appointment is booked',
        'Reminder: your DOCURA appointment',
      ]);
    });

    it('does not come for a cancelled appointment', async () => {
      const { patient, appointment } = await book();
      await deliverEvents();
      await makeDue(appointment.id);
      await db
        .update(appointments)
        .set({ status: 'cancelled' })
        .where(eq(appointments.id, appointment.id));
      await app.get(RemindersService).sendDue();
      await deliverEvents();
      expect(await remindersFor(patient)).toHaveLength(0);
      expect((await reminderOf(appointment.id)).handledAt).not.toBeNull();
    });

    it('moves with the appointment when the patient reschedules', async () => {
      const { patient, appointment, doctorId, clinicId } = await book();
      await deliverEvents();
      await makeDue(appointment.id);
      await app.get(RemindersService).sendDue(); // the old reminder was already sent
      const startsAt = new Date(
        appointment.startsAt.getTime() + 48 * 3_600_000,
      );
      const endsAt = new Date(startsAt.getTime() + 30 * 60_000);
      const [slot] = await db
        .insert(slots)
        .values({ doctorId, clinicId, startsAt, endsAt })
        .returning();

      await change(patient, appointment.id, 'reschedule')
        .send({ slotId: slot.id })
        .expect(200);
      await waitFor(async () => {
        const { handledAt } = await reminderOf(appointment.id);
        return handledAt === null;
      });
      const { remindAt } = await reminderOf(appointment.id);
      expect(startsAt.getTime() - remindAt.getTime()).toBe(24 * 3_600_000);
    });

    it('is not scheduled for an appointment in the next hour', async () => {
      const { appointment } = await book(1);
      await deliverEvents();
      expect(await reminderOf(appointment.id)).toBeUndefined();
    });
  });
});

it('waits while the same doctor is being booked, so one time never has two visits', async () => {
  const { patient, holdId, slotId, doctorId, clinicId } =
    await newReservation();
  const card = newCard('lost');
  await pay(patient, { holdId, paymentMethodId: card });
  await endHold(holdId); // charged but not booked yet, and the slot is free again
  const [{ startsAt }] = await db
    .select()
    .from(slots)
    .where(eq(slots.id, slotId));

  const other = await newPatient();
  let job: Promise<void> | undefined;
  await db.transaction(async (tx) => {
    // Another booking locks the doctor first, like every booking does.
    await tx
      .select()
      .from(doctors)
      .where(eq(doctors.id, doctorId))
      .for('update');
    job = reconcile(holdId);
    await new Promise((resolve) => setTimeout(resolve, 300));
    await tx.insert(appointments).values({
      userId: other.id,
      doctorId,
      clinicId,
      startsAt,
      status: 'confirmed',
    });
  });
  await job;

  expect(await appointmentsOf(other)).toHaveLength(1);
  expect(await appointmentsOf(patient)).toHaveLength(0);
  expect(stripe.withCard(card)[0].refunds).toBe(1);
});
