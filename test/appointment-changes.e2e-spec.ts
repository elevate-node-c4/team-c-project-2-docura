import './support/test-env';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { eq, sql } from 'drizzle-orm';
import request from 'supertest';
import type { App } from 'supertest/types';
import { AppModule } from '../src/app.module';
import { EventBus, type DomainEvent } from '../src/common/events/event-bus';
import { type Database, DRIZZLE } from '../src/database/database.module';
import {
  appointments,
  clinics,
  doctorClinics,
  doctors,
  refunds,
  slots,
  specialties,
  users,
} from '../src/database/schema';
import { SessionsService } from '../src/modules/auth/sessions.service';
import { REDIS } from '../src/redis/redis.module';
import { FakeRedis } from './support/fake-redis';
import { dropTestDatabase, resetTestDatabase } from './support/test-database';

let app: INestApplication<App>;
let db: Database;
let doctorId: string;
let clinicId: string;
let otherClinicId: string;
let ownerId: string;
let ownerAuth: string;
let otherAuth: string;
let unverifiedAuth: string;
let secondId: string;
const FEE = 36000;
const published: DomainEvent[] = [];

const api = () => request(app.getHttpServer());
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));
const bearer = (token: string) => `Bearer ${token}`;

/** A time `interval` from now, cut to the whole second so the 24h line can be hit precisely. */
const inFuture = (interval: string) =>
  sql`date_trunc('second', statement_timestamp()) + ${interval}::interval`;

async function appointment(
  startsIn: string,
  extra: Partial<typeof appointments.$inferInsert> = {},
) {
  const [row] = await db
    .insert(appointments)
    .values({
      userId: ownerId,
      doctorId,
      clinicId,
      startsAt: inFuture(startsIn) as unknown as Date,
      status: 'confirmed',
      feePiastres: FEE,
      ...extra,
    })
    .returning();
  return row;
}

async function slot(startsIn: string, atClinic = clinicId) {
  const [row] = await db
    .insert(slots)
    .values({
      doctorId,
      clinicId: atClinic,
      startsAt: inFuture(startsIn) as unknown as Date,
      endsAt: sql`${inFuture(startsIn)} + interval '30 minutes'`,
    })
    .returning();
  return row;
}

const cancel = (id: string, auth = ownerAuth) =>
  api().post(`/api/appointments/${id}/cancel`).set('authorization', auth);
const preview = (id: string, auth = ownerAuth) =>
  api()
    .get(`/api/appointments/${id}/cancellation-preview`)
    .set('authorization', auth);
const reschedule = (id: string, slotId: string, auth = ownerAuth) =>
  api()
    .post(`/api/appointments/${id}/reschedule`)
    .set('authorization', auth)
    .send({ slotId });
const reserve = (slotId: string, auth: string) =>
  api()
    .post('/api/booking/holds')
    .set('authorization', auth)
    .send({ slotId, expectedFeePiastres: FEE });
const row = async (id: string) =>
  (await db.select().from(appointments).where(eq(appointments.id, id)))[0];
const refundsOf = (id: string) =>
  db.select().from(refunds).where(eq(refunds.appointmentId, id));

beforeAll(async () => {
  await resetTestDatabase();
  const module = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(REDIS)
    .useValue(new FakeRedis())
    .compile();
  app = module.createNestApplication();
  await app.init();
  db = app.get<Database>(DRIZZLE);
  app.get(EventBus).subscribe('appointment.cancelled', 'test', (e) => {
    published.push(e);
    return Promise.resolve();
  });
  app.get(EventBus).subscribe('refund.requested', 'test', (e) => {
    published.push(e);
    return Promise.resolve();
  });
  app.get(EventBus).subscribe('appointment.rescheduled', 'test', (e) => {
    published.push(e);
    return Promise.resolve();
  });

  const [specialty] = await db
    .insert(specialties)
    .values({ name: 'Changes Cardiology' })
    .returning();
  const [doctor] = await db
    .insert(doctors)
    .values({
      name: 'Changes Doctor',
      specialtyId: specialty.id,
      verifiedAt: new Date(),
    })
    .returning();
  doctorId = doctor.id;
  const [main, side] = await db
    .insert(clinics)
    .values([{ name: 'Maadi' }, { name: 'Nasr City' }])
    .returning();
  clinicId = main.id;
  otherClinicId = side.id;
  await db.insert(doctorClinics).values([
    { doctorId, clinicId, feePiastres: FEE },
    { doctorId, clinicId: otherClinicId, feePiastres: 51000 },
  ]);
  const created = await db
    .insert(users)
    .values(
      [true, true, false].map((verified, index) => ({
        name: 'Changes Patient',
        email: `patient-changes-${index}@example.test`,
        phone: '01012345678',
        gender: 'male' as const,
        passwordHash: 'test',
        emailVerifiedAt: verified ? new Date() : null,
      })),
    )
    .returning();
  ownerId = created[0].id;
  secondId = created[1].id;
  const sessions = app.get(SessionsService);
  const token = async (index: number, emailVerified: boolean) =>
    bearer(
      (await sessions.start(db, { id: created[index].id, emailVerified }))
        .accessToken,
    );
  ownerAuth = await token(0, true);
  otherAuth = await token(1, true);
  unverifiedAuth = await token(2, false);
});

afterAll(async () => {
  await app?.close();
  await dropTestDatabase();
});

describe('BOOK-6 cancel an appointment (24-hour refund policy)', () => {
  it('previews a free cancellation 30 hours away without changing anything', async () => {
    const a = await appointment('30 hours');
    const res = await preview(a.id).expect(200);
    expect(res.body.message).toBe('No fees will be charged!');
    expect(res.body.data).toMatchObject({
      outcome: 'FREE_CANCELLATION',
      messageCode: 'CANCELLATION_FREE',
      refundAmountPiastres: FEE,
      refundExpectedBusinessDays: { min: 5, max: 10 },
    });
    expect((await row(a.id)).status).toBe('confirmed');
    expect(await refundsOf(a.id)).toHaveLength(0);
  });

  it('previews no refund 6 hours away', async () => {
    const a = await appointment('6 hours');
    const res = await preview(a.id).expect(200);
    expect(res.body.message).toBe('No refund available if you cancel now!');
    expect(res.body.data).toMatchObject({
      outcome: 'NO_REFUND',
      messageCode: 'CANCELLATION_NO_REFUND',
      refundAmountPiastres: 0,
      refundExpectedBusinessDays: null,
    });
  });

  it('free cancel: cancelled, refund pending, slot freed, events published', async () => {
    const free = await slot('50 hours');
    const a = await appointment('50 hours');
    // The slot is taken by the appointment, so nobody else can hold it.
    await reserve(free.id, otherAuth).expect(409);

    const res = await cancel(a.id).expect(200);
    expect(res.body).toMatchObject({
      code: 'APPOINTMENT_CANCELLED',
      message: 'Cancelled Successfully! No fees will be charged.',
      data: {
        status: 'cancelled',
        outcome: 'FREE_CANCELLATION',
        slotReleased: true,
        refund: {
          status: 'pending',
          amountPiastres: FEE,
          currency: 'EGP',
          expectedBusinessDays: { min: 5, max: 10 },
        },
      },
    });
    const saved = await row(a.id);
    expect(saved.status).toBe('cancelled');
    expect(saved.cancelledAt).not.toBeNull();
    const [refund] = await refundsOf(a.id);
    expect(refund).toMatchObject({ status: 'pending', amountPiastres: FEE });

    await reserve(free.id, otherAuth).expect(201); // the freed slot can be booked again
    await sleep(100);
    const names = published.map((e) => e.name);
    expect(names).toContain('appointment.cancelled');
    expect(names).toContain('refund.requested');
  });

  it('cancelling EXACTLY on the free side of the line is free; just inside is not', async () => {
    const free = await appointment('24 hours 3 seconds');
    expect((await cancel(free.id).expect(200)).body.data.outcome).toBe(
      'FREE_CANCELLATION',
    );
    const late = await appointment('23 hours 59 minutes 55 seconds');
    expect((await cancel(late.id).expect(200)).body.data.outcome).toBe(
      'NO_REFUND',
    );
  });

  it('no refund inside 24 hours: cancelled, slot freed, no refund row', async () => {
    const free = await slot('5 hours 40 minutes');
    const a = await appointment('5 hours 40 minutes');
    const res = await cancel(a.id).expect(200);
    expect(res.body.message).toContain('No refund available');
    expect(res.body.data).toMatchObject({
      outcome: 'NO_REFUND',
      messageCode: 'CANCELLATION_NO_REFUND',
      slotReleased: true,
      refund: null,
    });
    expect((await row(a.id)).status).toBe('cancelled');
    expect(await refundsOf(a.id)).toHaveLength(0);
    await reserve(free.id, otherAuth).expect(201);
  });

  it('decides at confirmation, not at the preview (free preview, late confirm)', async () => {
    const a = await appointment('24 hours 2 seconds');
    expect((await preview(a.id).expect(200)).body.data.outcome).toBe(
      'FREE_CANCELLATION',
    );
    await sleep(2_600);
    const res = await cancel(a.id).expect(200);
    expect(res.body.data.outcome).toBe('NO_REFUND');
    expect(res.body.data.refund).toBeNull();
    expect(await refundsOf(a.id)).toHaveLength(0);
  });

  it('two cancels at the same instant: cancelled once, one refund', async () => {
    const a = await appointment('72 hours');
    const results = await Promise.all([cancel(a.id), cancel(a.id)]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(results.find((r) => r.status === 409)?.body.code).toBe(
      'APPOINTMENT_ALREADY_CANCELLED',
    );
    expect(await refundsOf(a.id)).toHaveLength(1);
  });

  it('refuses completed, no-show, already-cancelled, started and unpaid appointments', async () => {
    const cases: [Partial<typeof appointments.$inferInsert>, string, string][] =
      [
        [{ status: 'completed' }, '-3 hours', 'APPOINTMENT_COMPLETED'],
        [{ status: 'no_show' }, '-3 hours', 'APPOINTMENT_NO_SHOW'],
        [{ status: 'cancelled' }, '72 hours', 'APPOINTMENT_ALREADY_CANCELLED'],
        [
          { status: 'pending_payment' },
          '72 hours',
          'APPOINTMENT_NOT_CONFIRMED',
        ],
        [{ status: 'confirmed' }, '-1 hour', 'APPOINTMENT_ALREADY_STARTED'],
      ];
    for (const [extra, startsIn, code] of cases) {
      const a = await appointment(startsIn, extra);
      const res = await cancel(a.id).expect(409);
      expect(res.body.code).toBe(code);
      await preview(a.id).expect(409);
      expect(await refundsOf(a.id)).toHaveLength(0);
    }
  });

  it("answers 404 for another patient's appointment, 401 for a guest and 403 unverified", async () => {
    const a = await appointment('72 hours');
    const res = await cancel(a.id, otherAuth).expect(404);
    expect(res.body.code).toBe('APPOINTMENT_NOT_FOUND');
    await preview(a.id, otherAuth).expect(404);
    expect((await row(a.id)).status).toBe('confirmed');
    await api().post(`/api/appointments/${a.id}/cancel`).expect(401);
    await cancel(a.id, unverifiedAuth).expect(403);
    await cancel('33333333-3333-4333-8333-333333333333').expect(404);
    await api()
      .post('/api/appointments/not-a-uuid/cancel')
      .set('authorization', ownerAuth)
      .expect(400);
  });

  it('a free cancellation of a zero-fee appointment creates no refund', async () => {
    const a = await appointment('72 hours', { feePiastres: 0 });
    const res = await cancel(a.id).expect(200);
    expect(res.body.data.outcome).toBe('FREE_CANCELLATION');
    expect(res.body.data.refund).toBeNull();
  });
});

describe('BOOK-7 reschedule an appointment', () => {
  it('moves to a free slot of the same doctor and clinic, freeing the old one', async () => {
    const oldSlot = await slot('100 hours');
    const newSlot = await slot('120 hours');
    const a = await appointment('100 hours');
    const res = await reschedule(a.id, newSlot.id).expect(200);
    expect(res.body).toMatchObject({
      code: 'APPOINTMENT_RESCHEDULED',
      data: {
        appointmentId: a.id,
        rescheduleCount: 1,
        status: 'confirmed',
        additionalChargePiastres: 0,
      },
    });
    const saved = await row(a.id);
    expect(saved.startsAt.getTime()).toBe(newSlot.startsAt.getTime());
    expect(saved.rescheduleCount).toBe(1);
    expect(saved.rescheduledAt).not.toBeNull();
    expect(await refundsOf(a.id)).toHaveLength(0);
    await reserve(oldSlot.id, otherAuth).expect(201); // old time is free
    await reserve(newSlot.id, otherAuth).expect(409); // new time is taken
    await sleep(100);
    expect(published.map((e) => e.name)).toContain('appointment.rescheduled');
  });

  it('can only be rescheduled once', async () => {
    const first = await slot('130 hours');
    const second = await slot('140 hours');
    const a = await appointment('110 hours');
    await reschedule(a.id, first.id).expect(200);
    const res = await reschedule(a.id, second.id).expect(409);
    expect(res.body.code).toBe('ALREADY_RESCHEDULED');
    expect((await row(a.id)).startsAt.getTime()).toBe(first.startsAt.getTime());
  });

  it('is refused inside 24 hours, and exactly 24h is still allowed', async () => {
    const target = await slot('200 hours');
    const soon = await appointment('23 hours 59 minutes 55 seconds');
    const res = await reschedule(soon.id, target.id).expect(409);
    expect(res.body.code).toBe('RESCHEDULE_WINDOW_CLOSED');
    expect((await row(soon.id)).rescheduleCount).toBe(0);

    const edge = await appointment('24 hours 3 seconds');
    await reschedule(edge.id, target.id).expect(200);
  });

  it('keeps the original appointment untouched when the new slot is taken or held', async () => {
    const takenByAppointment = await slot('210 hours');
    await appointment('210 hours', { userId: secondId });
    const heldSlot = await slot('220 hours');
    await reserve(heldSlot.id, otherAuth).expect(201);
    const a = await appointment('150 hours');
    const before = (await row(a.id)).startsAt.getTime();

    for (const target of [takenByAppointment, heldSlot]) {
      const res = await reschedule(a.id, target.id).expect(409);
      expect(res.body.code).toBe('SLOT_UNAVAILABLE');
    }
    await reschedule(a.id, '33333333-3333-4333-8333-333333333333').expect(409);
    const after = await row(a.id);
    expect(after.startsAt.getTime()).toBe(before);
    expect(after.rescheduleCount).toBe(0);
  });

  it('refuses another clinic, the same slot, and past or inactive times', async () => {
    const sideSlot = await slot('160 hours', otherClinicId);
    const a = await appointment('160 hours');
    const current = await slot('160 hours');
    expect((await reschedule(a.id, sideSlot.id).expect(422)).body.code).toBe(
      'RESCHEDULE_SLOT_MISMATCH',
    );
    expect((await reschedule(a.id, current.id).expect(409)).body.code).toBe(
      'RESCHEDULE_SAME_SLOT',
    );
    const past = await slot('-5 hours');
    await reschedule(a.id, past.id).expect(409);
    const beyondWindow = await slot('900 hours');
    await reschedule(a.id, beyondWindow.id).expect(409);
  });

  it('refuses completed and cancelled appointments', async () => {
    const target = await slot('230 hours');
    for (const status of ['completed', 'cancelled'] as const) {
      const a = await appointment('300 hours', { status });
      await reschedule(a.id, target.id).expect(409);
    }
  });

  it('two patients racing for the same new slot: exactly one wins', async () => {
    const target = await slot('240 hours');
    const [mine, theirs] = await Promise.all([
      appointment('250 hours'),
      appointment('260 hours', { userId: secondId }),
    ]);
    const results = await Promise.all([
      reschedule(mine.id, target.id),
      reschedule(theirs.id, target.id, otherAuth),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    const moved = [await row(mine.id), await row(theirs.id)].filter(
      (r) => r.startsAt.getTime() === target.startsAt.getTime(),
    );
    expect(moved).toHaveLength(1);
  });

  it("answers 404 for another patient's appointment and validates the body", async () => {
    const target = await slot('270 hours');
    const a = await appointment('280 hours');
    await reschedule(a.id, target.id, otherAuth).expect(404);
    await api()
      .post(`/api/appointments/${a.id}/reschedule`)
      .send({ slotId: target.id })
      .expect(401);
    await reschedule(a.id, target.id, unverifiedAuth).expect(403);
    await api()
      .post(`/api/appointments/${a.id}/reschedule`)
      .set('authorization', ownerAuth)
      .send({ slotId: 'abc', extra: 1 })
      .expect(400);
    expect((await row(a.id)).rescheduleCount).toBe(0);
  });

  it('cannot be used to dodge the rule: a rescheduled visit still cancels by the 24h line', async () => {
    const target = await slot('40 hours');
    const a = await appointment('60 hours');
    await reschedule(a.id, target.id).expect(200);
    const res = await cancel(a.id).expect(200);
    expect(res.body.data.outcome).toBe('FREE_CANCELLATION'); // 40h away, measured on the new time
    expect(await refundsOf(a.id)).toHaveLength(1);
  });
});
