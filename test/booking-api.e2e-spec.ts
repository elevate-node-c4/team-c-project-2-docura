/**
 * More test cases for the doctor profile, time slots and slot holds (BOOK-1 and
 * BOOK-2). The main flows are in booking.e2e-spec.ts. This file checks wrong input,
 * who may call each endpoint, and the limits of the rules.
 *
 * Every test makes its own doctor and slots, so the order doesn't matter.
 */
import './support/test-env';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { eq, type SQL, sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import type { App } from 'supertest/types';
import { AppModule } from '../src/app.module';
import { type Database, DRIZZLE } from '../src/database/database.module';
import {
  appointments,
  clinics,
  doctorClinics,
  doctorReviews,
  doctors,
  notifications,
  slotHolds,
  slots,
  specialties,
  users,
} from '../src/database/schema';
import { SessionsService } from '../src/modules/auth/sessions.service';
import { cairoDay, offsetDay } from '../src/modules/booking/cairo-time';
import { REDIS } from '../src/redis/redis.module';
import { FakeRedis } from './support/fake-redis';
import { dropTestDatabase, resetTestDatabase } from './support/test-database';

const FEE = 30000; // 300 EGP in piasters

let app: INestApplication<App>;
let db: Database;
let specialtyId: string;
let patientA: string;
let authA: string;
let authB: string;
let authUnverified: string;

// ---------- Small helpers ----------

type Listing = { doctorId: string; clinicId: string };
type SlotView = { id: string; status: string; available: boolean };
type HoldView = { id: string; createdAt: string; expiresAt: string };

const api = () => request(app.getHttpServer());

/** A date in Egypt, as YYYY-MM-DD. 0 is today and 1 is tomorrow. */
const cairoDate = (days: number) => offsetDay(cairoDay(new Date()), days);

/** A time in Egypt, for example cairoTime(1, '09:00') is tomorrow at 9 am. */
const cairoTime = (days: number, time: string) =>
  sql`(${cairoDate(days)}::date + ${time}::time) at time zone 'Africa/Cairo'`;

const profile = (doctorId: string) => api().get(`/api/doctors/${doctorId}`);

const availability = ({ doctorId, clinicId }: Listing, date?: string) =>
  api()
    .get(`/api/doctors/${doctorId}/clinics/${clinicId}/availability`)
    .query(date ? { date } : {});

const reserve = (auth: string, slotId: string, expectedFeePiastres = FEE) =>
  api()
    .post('/api/booking/holds')
    .set('authorization', auth)
    .send({ slotId, expectedFeePiastres });

const readHold = (auth: string, holdId: string) =>
  api().get(`/api/booking/holds/${holdId}`).set('authorization', auth);

const releaseHold = (auth: string, holdId: string) =>
  api().delete(`/api/booking/holds/${holdId}`).set('authorization', auth);

async function newClinic(name = 'Maadi Clinic', active = true) {
  const [clinic] = await db
    .insert(clinics)
    .values({ name, active })
    .returning();
  return clinic.id;
}

/** A doctor who works at one clinic. `changes` replaces the normal values. */
async function newDoctor(
  changes: Partial<typeof doctors.$inferInsert> = {},
): Promise<Listing> {
  const [doctor] = await db
    .insert(doctors)
    .values({
      name: 'Dr. Mona',
      specialtyId,
      verifiedAt: new Date(),
      ...changes,
    })
    .returning();
  const clinicId = await newClinic();
  await db
    .insert(doctorClinics)
    .values({ doctorId: doctor.id, clinicId, feePiastres: FEE });
  return { doctorId: doctor.id, clinicId };
}

/** A 30-minute slot. */
async function newSlot(listing: Listing, startsAt: SQL): Promise<string> {
  const [slot] = await db
    .insert(slots)
    .values({
      ...listing,
      startsAt,
      endsAt: sql`${startsAt} + interval '30 minutes'`,
    })
    .returning();
  return slot.id;
}

/** The status of one slot, as a patient sees it on the schedule. */
async function statusOf(listing: Listing, date: string, slotId: string) {
  const response = await availability(listing, date).expect(200);
  const { morning, afternoon, night } = response.body.groups;
  const all = [...morning, ...afternoon, ...night] as SlotView[];
  return all.find((slot) => slot.id === slotId)?.status;
}

// ---------- Start and stop the app ----------

beforeAll(async () => {
  await resetTestDatabase();
  const module = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(REDIS)
    .useValue(new FakeRedis())
    .compile();
  app = module.createNestApplication();
  await app.init();
  db = app.get<Database>(DRIZZLE);

  const [specialty] = await db
    .insert(specialties)
    .values({ name: 'Cardiology' })
    .returning();
  specialtyId = specialty.id;

  const [a, b, c] = await db
    .insert(users)
    .values(
      [true, true, false].map((verified, index) => ({
        name: 'Test Patient',
        email: `patient-api-${index}@example.test`,
        phone: '01012345678',
        gender: 'male' as const,
        passwordHash: 'test',
        emailVerifiedAt: verified ? new Date() : null,
      })),
    )
    .returning();
  patientA = a.id;
  const sessions = app.get(SessionsService);
  const token = async (id: string, emailVerified: boolean) =>
    'Bearer ' + (await sessions.start(db, { id, emailVerified })).accessToken;
  authA = await token(a.id, true);
  authB = await token(b.id, true);
  authUnverified = await token(c.id, false);
});

afterAll(async () => {
  await app?.close();
  await dropTestDatabase();
});

// ---------- GET /api/doctors/:doctorId ----------

describe('doctor profile', () => {
  it('answers 400 for an id that is not a UUID and 404 for an unknown doctor', async () => {
    await profile('not-a-uuid').expect(400);
    const unknown = await profile(randomUUID()).expect(404);
    expect(unknown.body.code).toBe('NOT_FOUND');
  });

  it.each([
    ['is not active', { active: false }],
    ['is not verified', { verifiedAt: null }],
  ])('hides a doctor who %s, and nobody can book them', async (_, changes) => {
    const doctor = await newDoctor(changes);
    const slotId = await newSlot(doctor, cairoTime(1, '09:00'));

    await profile(doctor.doctorId).expect(404);
    await availability(doctor).expect(404);
    const booking = await reserve(authA, slotId).expect(409);
    expect(booking.body.code).toBe('SLOT_UNAVAILABLE');
  });

  it('shows only the clinics that are open', async () => {
    const doctor = await newDoctor();
    const closedClinic = await newClinic('Closed Clinic', false);
    await db.insert(doctorClinics).values({
      doctorId: doctor.doctorId,
      clinicId: closedClinic,
      feePiastres: FEE,
    });

    const response = await profile(doctor.doctorId).expect(200);
    expect(response.body.clinics).toEqual([
      {
        id: doctor.clinicId,
        name: 'Maadi Clinic',
        placeType: null,
        feePiastres: FEE,
        currency: 'EGP',
      },
    ]);
  });

  it('shows the rating in stars and the 10 newest published reviews', async () => {
    const { doctorId } = await newDoctor({
      ratingHundredths: 440,
      ratingCount: 12,
    });
    const published = Array.from({ length: 12 }, (_, index) => ({
      doctorId,
      rating: 4,
      comment: `Review ${index + 1}`, // Review 1 is the newest
      publishedAt: sql`now() - ${index + 1} * interval '1 day'`,
    }));
    await db.insert(doctorReviews).values([
      ...published,
      { doctorId, rating: 1, comment: 'Not published' },
      {
        doctorId,
        rating: 1,
        comment: 'Published tomorrow',
        publishedAt: sql`now() + interval '1 day'`,
      },
    ]);

    const response = await profile(doctorId).expect(200);
    expect(response.body.rating).toBe(4.4);
    expect(
      response.body.reviews.map(
        (review: { comment: string }) => review.comment,
      ),
    ).toEqual(published.slice(0, 10).map((review) => review.comment));
  });

  it('shows the heart and the bell only to a verified patient', async () => {
    const { doctorId } = await newDoctor();

    const guest = await profile(doctorId).expect(200);
    const unverified = await profile(doctorId)
      .set('authorization', authUnverified)
      .expect(200);
    for (const response of [guest, unverified]) {
      expect(response.body.canViewNotifications).toBe(false);
      expect(response.body).not.toHaveProperty('isFavorite');
      expect(response.body).not.toHaveProperty('hasUnreadNotifications');
    }

    await db.insert(notifications).values({ userId: patientA });
    const unread = await profile(doctorId)
      .set('authorization', authA)
      .expect(200);
    expect(unread.body).toMatchObject({
      canViewNotifications: true,
      isFavorite: false,
      hasUnreadNotifications: true,
    });

    await db
      .update(notifications)
      .set({ readAt: new Date() })
      .where(eq(notifications.userId, patientA));
    const read = await profile(doctorId)
      .set('authorization', authA)
      .expect(200);
    expect(read.body.hasUnreadNotifications).toBe(false);
  });
});

// ---------- GET /api/doctors/:doctorId/clinics/:clinicId/availability ----------

describe('available time slots', () => {
  it('answers 400 for a wrong id, a wrong date or an unknown filter', async () => {
    const doctor = await newDoctor();
    await availability({ ...doctor, doctorId: 'abc' }).expect(400);
    await availability({ ...doctor, clinicId: 'abc' }).expect(400);

    for (const date of ['tomorrow', '25-12-2027', '2027-02-30', '2027-13-01']) {
      const response = await availability(doctor, date).expect(400);
      expect(response.body.code).toBe('VALIDATION_FAILED');
      expect(response.body.errors[0].field).toBe('date');
    }

    const extra = await availability(doctor).query({ day: '1' }).expect(400);
    expect(extra.body.errors[0].field).toBe('day');
  });

  it('answers 404 for a clinic where the doctor does not work', async () => {
    const doctor = await newDoctor();
    const otherDoctor = await newDoctor();
    await availability({ ...doctor, clinicId: randomUUID() }).expect(404);
    await availability({ ...doctor, clinicId: otherDoctor.clinicId }).expect(
      404,
    );
  });

  it('shows today when no date is sent, and a window of 30 days', async () => {
    const doctor = await newDoctor();
    const response = await availability(doctor).expect(200);

    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.body).toMatchObject({
      date: cairoDate(0),
      firstDate: cairoDate(0),
      lastDate: cairoDate(29),
      timeZone: 'Africa/Cairo',
      clinic: { id: doctor.clinicId, feePiastres: FEE, currency: 'EGP' },
    });
  });

  it('lets patients book on the last day of the window, but not the day after', async () => {
    const doctor = await newDoctor();
    const lastDay = await newSlot(doctor, cairoTime(29, '12:00'));
    const tooLate = await newSlot(doctor, cairoTime(30, '12:00'));

    expect(await statusOf(doctor, cairoDate(29), lastDay)).toBe('available');
    expect(await statusOf(doctor, cairoDate(30), tooLate)).toBeUndefined();

    await reserve(authA, lastDay).expect(201);
    const refused = await reserve(authA, tooLate).expect(409);
    expect(refused.body.code).toBe('SLOT_UNAVAILABLE');
  });

  it('lists each working day once, and a day off is empty and not an error', async () => {
    const doctor = await newDoctor();
    await newSlot(doctor, cairoTime(4, '10:00'));
    await newSlot(doctor, cairoTime(2, '10:00'));
    await newSlot(doctor, cairoTime(2, '11:00'));

    const dayOff = await availability(doctor, cairoDate(3)).expect(200);
    expect(dayOff.body.workingDates).toEqual([cairoDate(2), cairoDate(4)]);
    expect(dayOff.body.groups).toEqual({
      morning: [],
      afternoon: [],
      night: [],
    });
  });

  it('starts the afternoon at 12:00 and the night at 18:00', async () => {
    const doctor = await newDoctor();
    // Added out of order on purpose: the answer must be sorted by time.
    const at1800 = await newSlot(doctor, cairoTime(1, '18:00'));
    const at1200 = await newSlot(doctor, cairoTime(1, '12:00'));
    const at1730 = await newSlot(doctor, cairoTime(1, '17:30'));
    const at1130 = await newSlot(doctor, cairoTime(1, '11:30'));

    const response = await availability(doctor, cairoDate(1)).expect(200);
    const groups = response.body.groups as Record<string, SlotView[]>;
    const ids = (name: string) => groups[name].map((slot) => slot.id);
    expect(ids('morning')).toEqual([at1130]);
    expect(ids('afternoon')).toEqual([at1200, at1730]);
    expect(ids('night')).toEqual([at1800]);
  });

  it('shows a time that has already started as past, not available', async () => {
    const doctor = await newDoctor();
    const slotId = await newSlot(doctor, sql`now()`);
    expect(await statusOf(doctor, cairoDate(0), slotId)).toBe('past');

    const response = await availability(doctor).expect(200);
    expect(response.body.workingDates).toEqual([]);
  });

  it('makes the slot free again when the appointment is cancelled', async () => {
    const doctor = await newDoctor();
    const startsAt = cairoTime(1, '10:00');
    const slotId = await newSlot(doctor, startsAt);
    const [appointment] = await db
      .insert(appointments)
      .values({ ...doctor, startsAt, userId: patientA, status: 'confirmed' })
      .returning();
    expect(await statusOf(doctor, cairoDate(1), slotId)).toBe('booked');

    await db
      .update(appointments)
      .set({ status: 'cancelled' })
      .where(eq(appointments.id, appointment.id));
    expect(await statusOf(doctor, cairoDate(1), slotId)).toBe('available');
    await reserve(authA, slotId).expect(201);
  });
});

// ---------- /api/booking/holds ----------

describe('who can hold a slot', () => {
  const holdPath = `/api/booking/holds/${randomUUID()}`;

  it.each([
    ['post', '/api/booking/holds'],
    ['get', holdPath],
    ['delete', holdPath],
  ] as const)(
    '%s %s: 401 for a guest, 403 when the email is not verified',
    async (method, path) => {
      const guest = await api()[method](path).expect(401);
      expect(guest.body.code).toBe('UNAUTHENTICATED');

      const badToken = await api()
        [method](path)
        .set('authorization', 'Bearer wrong-token')
        .expect(401);
      expect(badToken.body.code).toBe('UNAUTHENTICATED');

      const unverified = await api()
        [method](path)
        .set('authorization', authUnverified)
        .expect(403);
      expect(unverified.body.code).toBe('EMAIL_NOT_VERIFIED');
    },
  );
});

describe('hold a slot', () => {
  it('returns the hold with its price and a 10-minute limit', async () => {
    const doctor = await newDoctor();
    const slotId = await newSlot(doctor, cairoTime(1, '09:00'));

    const response = await reserve(authA, slotId).expect(201);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.body).toEqual({
      id: expect.any(String),
      slotId,
      doctorId: doctor.doctorId,
      clinicId: doctor.clinicId,
      startsAt: expect.any(String),
      createdAt: expect.any(String),
      expiresAt: expect.any(String),
      extendedAt: null,
      feePiastres: FEE,
      currency: 'EGP',
    });
    const { createdAt, expiresAt, id } = response.body as HoldView;
    expect(Date.parse(expiresAt) - Date.parse(createdAt)).toBe(10 * 60_000);

    // Reading the hold gives the same answer.
    await readHold(authA, id).expect(200, response.body);
  });

  it.each([
    ['nothing', {}, 'slotId'],
    ['a slot id that is not a UUID', { slotId: 'abc' }, 'slotId'],
    ['no price', { expectedFeePiastres: undefined }, 'expectedFeePiastres'],
    ['a negative price', { expectedFeePiastres: -1 }, 'expectedFeePiastres'],
    ['a decimal price', { expectedFeePiastres: 10.5 }, 'expectedFeePiastres'],
    ['a text price', { expectedFeePiastres: '30000' }, 'expectedFeePiastres'],
    ['another user id', { userId: randomUUID() }, 'userId'],
  ])('answers 400 when the body has %s', async (name, changes, field) => {
    const valid = { slotId: randomUUID(), expectedFeePiastres: FEE };
    const body = name === 'nothing' ? {} : { ...valid, ...changes };

    const response = await api()
      .post('/api/booking/holds')
      .set('authorization', authA)
      .send(body)
      .expect(400);
    expect(response.body.code).toBe('VALIDATION_FAILED');
    expect(response.body.errors[0].field).toBe(field);
  });

  it('answers 409 for a slot that does not exist', async () => {
    const response = await reserve(authA, randomUUID()).expect(409);
    expect(response.body.code).toBe('SLOT_UNAVAILABLE');
  });

  it('tells the patient the new price, and holds nothing until they accept it', async () => {
    const doctor = await newDoctor();
    const slotId = await newSlot(doctor, cairoTime(1, '09:00'));
    await db
      .update(doctorClinics)
      .set({ feePiastres: 45000 })
      .where(eq(doctorClinics.doctorId, doctor.doctorId));

    const oldPrice = await reserve(authA, slotId, FEE).expect(409);
    expect(oldPrice.body).toMatchObject({
      code: 'SLOT_PRICE_CHANGED',
      details: { feePiastres: 45000, currency: 'EGP' },
    });
    expect(await statusOf(doctor, cairoDate(1), slotId)).toBe('available');

    const newPrice = await reserve(authA, slotId, 45000).expect(201);
    expect(newPrice.body.feePiastres).toBe(45000);
  });

  it('makes one hold when the same patient taps twice at the same time', async () => {
    const doctor = await newDoctor();
    const slotId = await newSlot(doctor, cairoTime(1, '09:00'));

    const [first, second] = await Promise.all([
      reserve(authA, slotId),
      reserve(authA, slotId),
    ]);
    expect([first.status, second.status]).toEqual([201, 201]);
    expect(first.body.id).toBe(second.body.id);

    const rows = await db
      .select()
      .from(slotHolds)
      .where(eq(slotHolds.slotId, slotId));
    expect(rows).toHaveLength(1);
  });
});

describe('read and release a hold', () => {
  it('answers 400 for an id that is not a UUID', async () => {
    await readHold(authA, 'abc').expect(400);
    await releaseHold(authA, 'abc').expect(400);
  });

  it('answers 404 for a hold that does not exist', async () => {
    const response = await readHold(authA, randomUUID()).expect(404);
    expect(response.body.code).toBe('HOLD_NOT_FOUND');
  });

  it('gives the slot back when the patient leaves checkout', async () => {
    const doctor = await newDoctor();
    const slotId = await newSlot(doctor, cairoTime(1, '09:00'));
    const hold = (await reserve(authA, slotId).expect(201)).body as HoldView;

    expect(await statusOf(doctor, cairoDate(1), slotId)).toBe('held');
    const taken = await reserve(authB, slotId).expect(409);
    expect(taken.body.code).toBe('SLOT_UNAVAILABLE');

    await releaseHold(authA, hold.id).expect(204);
    expect(await statusOf(doctor, cairoDate(1), slotId)).toBe('available');
    const ended = await readHold(authA, hold.id).expect(409);
    expect(ended.body.code).toBe('HOLD_EXPIRED');

    // Releasing twice is not an error, and it must not end the next patient's hold.
    const next = (await reserve(authB, slotId).expect(201)).body as HoldView;
    await releaseHold(authA, hold.id).expect(204);
    await readHold(authB, next.id).expect(200);
  });
});
