import './support/test-env';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { eq, sql } from 'drizzle-orm';
import request from 'supertest';
import type { App } from 'supertest/types';
import { AppModule } from '../src/app.module';
import { type Database, DRIZZLE } from '../src/database/database.module';
import {
  appointments,
  clinics,
  doctorClinics,
  doctorFavorites,
  doctorReviews,
  doctors,
  slotHolds,
  slots,
  specialties,
  users,
} from '../src/database/schema';
import { SessionsService } from '../src/modules/auth/sessions.service';
import { SlotHoldsService } from '../src/modules/booking/slot-holds.service';
import { REDIS } from '../src/redis/redis.module';
import { FakeRedis } from './support/fake-redis';
import { dropTestDatabase, resetTestDatabase } from './support/test-database';

let app: INestApplication<App>;
let db: Database;
let firstUser: string;
let secondUser: string;
let firstAuth: string;
let secondAuth: string;
let unverifiedAuth: string;
let doctorId: string;
let mainClinic: string;
let sideClinic: string;
let morningSlot: string;
let afternoonSlot: string;
let eveningSlot: string;
let overlapSlot: string;
let sideClinicSlot: string;
let day: string;
const fee = 36000;

const api = () => request(app.getHttpServer());
const availability = (clinicId: string) =>
  `/api/doctors/${doctorId}/clinics/${clinicId}/availability`;
const reserve = (authorization: string, slotId: string) =>
  api()
    .post('/api/booking/holds')
    .set('authorization', authorization)
    .send({ slotId, expectedFeePiastres: fee });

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
    .values({ name: 'Booking Cardiology' })
    .returning();
  const [doctor] = await db
    .insert(doctors)
    .values({
      name: 'Booking Doctor',
      specialtyId: specialty.id,
      verifiedAt: new Date(),
      university: 'Cairo University',
      yearsOfExperience: 8,
      patientsCount: 400,
    })
    .returning();
  doctorId = doctor.id;
  const [main, side] = await db
    .insert(clinics)
    .values([{ name: 'Maadi' }, { name: 'Nasr City' }])
    .returning();
  mainClinic = main.id;
  sideClinic = side.id;
  await db.insert(doctorClinics).values([
    { doctorId, clinicId: mainClinic, feePiastres: fee },
    { doctorId, clinicId: sideClinic, feePiastres: 51000 },
  ]);
  const cairoTomorrow = sql`(statement_timestamp() at time zone 'Africa/Cairo')::date + 1`;
  const time = (hour: string) =>
    sql`((${cairoTomorrow}) + ${hour}::time) at time zone 'Africa/Cairo'`;
  const { rows } = await db.execute<{ date: string }>(
    sql`select to_char(${cairoTomorrow}, 'YYYY-MM-DD') as date`,
  );
  day = rows[0].date;
  const [morning, afternoon, evening, overlap, sideOnly] = await db
    .insert(slots)
    .values(
      [
        { clinicId: mainClinic, hour: '09:00' },
        { clinicId: mainClinic, hour: '14:00' },
        { clinicId: mainClinic, hour: '19:00' },
        { clinicId: sideClinic, hour: '09:15' },
        { clinicId: sideClinic, hour: '20:00' },
      ].map(({ clinicId, hour }) => ({
        doctorId,
        clinicId,
        startsAt: time(hour),
        endsAt: sql`${time(hour)} + interval '30 minutes'`,
      })),
    )
    .returning();
  morningSlot = morning.id;
  afternoonSlot = afternoon.id;
  eveningSlot = evening.id;
  overlapSlot = overlap.id;
  sideClinicSlot = sideOnly.id;
  const [a, b, c] = await db
    .insert(users)
    .values(
      [true, true, false].map((verified, index) => ({
        name: 'Booking Patient',
        email: `patient-book-${index}@example.test`,
        phone: '01012345678',
        gender: 'male' as const,
        passwordHash: 'test',
        emailVerifiedAt: verified ? new Date() : null,
      })),
    )
    .returning();
  firstUser = a.id;
  secondUser = b.id;
  const session = app.get(SessionsService);
  firstAuth =
    'Bearer ' +
    (await session.start(db, { id: a.id, emailVerified: true })).accessToken;
  secondAuth =
    'Bearer ' +
    (await session.start(db, { id: b.id, emailVerified: true })).accessToken;
  unverifiedAuth =
    'Bearer ' +
    (await session.start(db, { id: c.id, emailVerified: false })).accessToken;
  await db.insert(doctorFavorites).values({ userId: firstUser, doctorId });
  await db.insert(doctorReviews).values([
    {
      doctorId,
      rating: 5,
      comment: 'Published review',
      publishedAt: new Date(),
    },
    { doctorId, rating: 4, comment: 'Draft review' },
  ]);
  await db.insert(appointments).values({
    doctorId,
    clinicId: mainClinic,
    startsAt: afternoon.startsAt,
    status: 'confirmed',
    userId: firstUser,
  });
});

afterAll(async () => {
  await app?.close();
  await dropTestDatabase();
});

it('returns profile sections and active clinic prices without exposing another account’s favorites', async () => {
  const path = `/api/doctors/${doctorId}`;
  const guest = await api().get(path).expect(200);
  expect(guest.body).toMatchObject({
    university: 'Cairo University',
    yearsOfExperience: 8,
    patientsCount: 400,
    reviews: [{ comment: 'Published review' }],
    clinics: expect.arrayContaining([
      expect.objectContaining({ id: mainClinic, feePiastres: fee }),
      expect.objectContaining({ id: sideClinic, feePiastres: 51000 }),
    ]),
  });
  expect(guest.body.isFavorite).toBeUndefined();
  const favorite = await api()
    .get(path)
    .set('authorization', firstAuth)
    .expect(200);
  expect(favorite.body.isFavorite).toBe(true);
  const other = await api()
    .get(path)
    .set('authorization', secondAuth)
    .expect(200);
  expect(other.body.isFavorite).toBe(false);
});

it('uses Cairo scheduling, groups periods, exposes booked slots and returns empty dates', async () => {
  const main = await api()
    .get(availability(mainClinic))
    .query({ date: day })
    .expect(200);
  expect(main.body).toMatchObject({
    timeZone: 'Africa/Cairo',
    date: day,
    clinic: { feePiastres: fee },
    groups: {
      morning: [{ id: morningSlot, available: true }],
      afternoon: [{ id: afternoonSlot, available: false, status: 'booked' }],
      night: [{ id: eveningSlot, available: true }],
    },
  });
  const side = await api()
    .get(availability(sideClinic))
    .query({ date: day })
    .expect(200);
  expect(side.body).toMatchObject({
    clinic: { feePiastres: 51000 },
    groups: { night: [{ id: sideClinicSlot }] },
  });
  const blank = await api()
    .get(availability(mainClinic))
    .query({ date: '2090-01-01' })
    .expect(200);
  expect(blank.body.groups).toEqual({ morning: [], afternoon: [], night: [] });
});

it('requires verification, rejects booked slots and reports changed prices', async () => {
  await api()
    .post('/api/booking/holds')
    .send({ slotId: morningSlot, expectedFeePiastres: fee })
    .expect(401);
  await reserve(unverifiedAuth, morningSlot).expect(403);
  await reserve(firstAuth, afternoonSlot).expect(409);
  const stale = await api()
    .post('/api/booking/holds')
    .set('authorization', firstAuth)
    .send({ slotId: morningSlot, expectedFeePiastres: 1 })
    .expect(409);
  expect(stale.body.code).toBe('SLOT_PRICE_CHANGED');
});

it('grants one concurrent reservation, blocks overlapping clinic slots, and isolates checkout', async () => {
  const concurrent = await Promise.all([
    reserve(firstAuth, morningSlot),
    reserve(secondAuth, morningSlot),
  ]);
  expect(concurrent.map(({ status }) => status).sort()).toEqual([201, 409]);
  const firstWon = concurrent[0].status === 201;
  const hold = concurrent[firstWon ? 0 : 1].body;
  const owner = firstWon ? firstAuth : secondAuth;
  const other = firstWon ? secondAuth : firstAuth;
  expect(Date.parse(hold.expiresAt) - Date.parse(hold.createdAt)).toBe(600000);
  await reserve(owner, morningSlot).expect(201, hold);
  const side = await api()
    .get(availability(sideClinic))
    .query({ date: day })
    .expect(200);
  expect(side.body.groups.morning).toMatchObject([
    { id: overlapSlot, status: 'held', available: false },
  ]);
  await api()
    .get(`/api/booking/holds/${hold.id}`)
    .set('authorization', other)
    .expect(404);
  await api()
    .delete(`/api/booking/holds/${hold.id}`)
    .set('authorization', other)
    .expect(204);
  await api()
    .get(`/api/booking/holds/${hold.id}`)
    .set('authorization', owner)
    .expect(200);
  expect(
    await db
      .select()
      .from(appointments)
      .where(eq(appointments.startsAt, new Date(hold.startsAt))),
  ).toEqual([]);
  await api()
    .delete(`/api/booking/holds/${hold.id}`)
    .set('authorization', owner)
    .expect(204);
  await reserve(other, morningSlot).expect(201);
});

it('locks fees, extends once for 3-D Secure, and frees expired holds even before cleanup', async () => {
  const reservation = await reserve(firstAuth, eveningSlot).expect(201);
  const hold = reservation.body;
  await db
    .update(doctorClinics)
    .set({ feePiastres: 45000 })
    .where(eq(doctorClinics.clinicId, mainClinic));
  const service = app.get(SlotHoldsService);
  await expect(
    service.extendForThreeDS(secondUser, hold.id),
  ).rejects.toMatchObject({
    response: { code: 'HOLD_NOT_FOUND' },
  });
  const extended = await service.extendForThreeDS(firstUser, hold.id);
  expect(extended.feePiastres).toBe(fee);
  expect(extended.expiresAt.getTime() - Date.parse(hold.expiresAt)).toBe(
    300000,
  );
  expect(
    (await service.extendForThreeDS(firstUser, hold.id)).expiresAt,
  ).toEqual(extended.expiresAt);

  await db
    .update(slotHolds)
    .set({
      createdAt: sql`now() - interval '16 minutes'`,
      expiresAt: sql`now() - interval '1 second'`,
    })
    .where(eq(slotHolds.id, hold.id));
  const availabilityNow = await api()
    .get(availability(mainClinic))
    .query({ date: day })
    .expect(200);
  expect(availabilityNow.body.groups.night).toMatchObject([
    { id: eveningSlot, status: 'available' },
  ]);
  await api()
    .get(`/api/booking/holds/${hold.id}`)
    .set('authorization', firstAuth)
    .expect(409);
  await api()
    .post('/api/booking/holds')
    .set('authorization', secondAuth)
    .send({ slotId: eveningSlot, expectedFeePiastres: 45000 })
    .expect(201);
  await service.expireDue();
  const [expired] = await db
    .select()
    .from(slotHolds)
    .where(eq(slotHolds.id, hold.id));
  expect(expired.closeReason).toBe('expired');
});

it('rejects past, out-of-window and inactive clinic slots', async () => {
  const [past, outside] = await db
    .insert(slots)
    .values([
      {
        doctorId,
        clinicId: sideClinic,
        startsAt: sql`now() - interval '1 minute'`,
        endsAt: sql`now() + interval '29 minutes'`,
      },
      {
        doctorId,
        clinicId: sideClinic,
        startsAt: sql`now() + interval '31 days'`,
        endsAt: sql`now() + interval '31 days 30 minutes'`,
      },
    ])
    .returning();
  for (const slotId of [past.id, outside.id]) {
    await api()
      .post('/api/booking/holds')
      .set('authorization', firstAuth)
      .send({ slotId, expectedFeePiastres: 51000 })
      .expect(409);
  }
  await db
    .update(doctorClinics)
    .set({ active: false })
    .where(eq(doctorClinics.clinicId, sideClinic));
  await api().get(availability(sideClinic)).query({ date: day }).expect(404);
  await api()
    .post('/api/booking/holds')
    .set('authorization', firstAuth)
    .send({ slotId: sideClinicSlot, expectedFeePiastres: 51000 })
    .expect(409);
});

it('consumes a valid hold atomically with a confirmed appointment', async () => {
  await db
    .update(doctorClinics)
    .set({ active: true })
    .where(eq(doctorClinics.clinicId, sideClinic));
  const reservation = await api()
    .post('/api/booking/holds')
    .set('authorization', firstAuth)
    .send({ slotId: sideClinicSlot, expectedFeePiastres: 51000 })
    .expect(201);
  const holdId = String(reservation.body.id);
  const service = app.get(SlotHoldsService);
  await db.transaction(async (tx) => {
    const hold = await service.lockForCheckout(tx, firstUser, holdId);
    await tx
      .insert(appointments)
      .values({
        userId: firstUser,
        doctorId: hold.doctorId,
        clinicId: hold.clinicId,
        startsAt: hold.startsAt,
        status: 'confirmed',
      });
    await service.consumeForCheckout(tx, firstUser, holdId);
  });
  await api()
    .get('/api/booking/holds/' + holdId)
    .set('authorization', firstAuth)
    .expect(409);
  const updated = await api()
    .get(availability(sideClinic))
    .query({ date: day })
    .expect(200);
  expect(updated.body.groups.night).toMatchObject([
    { id: sideClinicSlot, status: 'booked' },
  ]);
});
