import './support/test-env';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { and, eq, isNull, sql } from 'drizzle-orm';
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
  doctorQuestions,
  doctors,
  notifications,
  outboxEvents,
  slots,
  specialties,
  users,
} from '../src/database/schema';
import { MailService, type MailMessage } from '../src/mail/mail.module';
import { RemindersService } from '../src/modules/booking/reminders.service';
import { SessionsService } from '../src/modules/auth/sessions.service';
import { REDIS } from '../src/redis/redis.module';
import { FakeRedis } from './support/fake-redis';
import { dropTestDatabase, resetTestDatabase } from './support/test-database';

class FakeMail {
  sent: MailMessage[] = [];
  send(message: MailMessage): Promise<void> {
    this.sent.push(message);
    return Promise.resolve();
  }
}

const redis = new FakeRedis();
const mail = new FakeMail();
let app: INestApplication<App>;
let db: Database;
let doctorId: string;
let clinicId: string;
let specialtyId: string;
let sara: Patient;
let omar: Patient;
let unverified: Patient;

interface Patient {
  id: string;
  auth: string;
}

const api = () => request(app.getHttpServer());
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));
const FEE = 36000;
let emailCounter = 0;

async function waitFor(ready: () => Promise<boolean> | boolean) {
  const deadline = Date.now() + 10_000;
  while (!(await ready())) {
    if (Date.now() > deadline) throw new Error('Waited too long');
    await sleep(20);
  }
}

async function newPatient(verified = true): Promise<Patient> {
  const [user] = await db
    .insert(users)
    .values({
      name: 'Inbox Patient',
      email: `inbox-${emailCounter++}@example.test`,
      phone: '01012345678',
      gender: 'female',
      passwordHash: 'test',
      emailVerifiedAt: verified ? new Date() : null,
    })
    .returning();
  const tokens = await app
    .get(SessionsService)
    .start(db, { id: user.id, emailVerified: verified });
  return { id: user.id, auth: `Bearer ${tokens.accessToken}` };
}

/** An inbox entry made `age` ago ("2 hours", "30 hours"), read or not. */
async function notify(
  patient: Patient,
  title: string,
  age: string,
  options: { read?: boolean } = {},
) {
  const [row] = await db
    .insert(notifications)
    .values({
      userId: patient.id,
      type: 'test',
      title,
      body: `${title} body`,
      createdAt:
        sql`statement_timestamp() - ${age}::interval` as unknown as Date,
      readAt: options.read ? new Date() : null,
    })
    .returning();
  return row;
}

const inbox = (patient: Patient, query = '') =>
  api().get(`/api/notifications${query}`).set('authorization', patient.auth);
const readAll = (patient: Patient, group: string) =>
  api()
    .post('/api/notifications/read-all')
    .set('authorization', patient.auth)
    .send({ group });
const titles = (page: { items: { title: string }[] }) =>
  page.items.map((item) => item.title);

const inFuture = (interval: string) =>
  sql`date_trunc('second', statement_timestamp()) + ${interval}::interval`;

async function appointment(owner: Patient, startsIn: string, fee = FEE) {
  const [row] = await db
    .insert(appointments)
    .values({
      userId: owner.id,
      doctorId,
      clinicId,
      startsAt: inFuture(startsIn) as unknown as Date,
      status: 'confirmed',
      feePiastres: fee,
    })
    .returning();
  return row;
}

async function slot(startsIn: string) {
  const [row] = await db
    .insert(slots)
    .values({
      doctorId,
      clinicId,
      startsAt: inFuture(startsIn) as unknown as Date,
      endsAt: sql`${inFuture(startsIn)} + interval '30 minutes'`,
    })
    .returning();
  return row;
}

async function answeredQuestion(owner: Patient) {
  const [row] = await db
    .insert(doctorQuestions)
    .values({
      userId: owner.id,
      specialtyId,
      question: 'encrypted',
      answer: 'encrypted',
      status: 'answered',
      answeredAt: new Date(),
    })
    .returning();
  return row;
}

const ofUser = (patient: Patient) =>
  db.select().from(notifications).where(eq(notifications.userId, patient.id));

async function waitForNotification(patient: Patient, type: string) {
  await waitFor(async () => {
    const rows = await ofUser(patient);
    return rows.some((row) => row.type === type);
  });
  return (await ofUser(patient)).filter((row) => row.type === type);
}

beforeAll(async () => {
  await resetTestDatabase();
  const module = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(REDIS)
    .useValue(redis)
    .overrideProvider(MailService)
    .useValue(mail)
    .compile();
  app = module.createNestApplication({ logger: false });
  await app.init();
  db = app.get<Database>(DRIZZLE);

  const [specialty] = await db
    .insert(specialties)
    .values({ name: 'Inbox Cardiology' })
    .returning();
  specialtyId = specialty.id;
  const [doctor] = await db
    .insert(doctors)
    .values({
      name: 'Omar Ahmed',
      specialtyId: specialty.id,
      verifiedAt: new Date(),
    })
    .returning();
  doctorId = doctor.id;
  const [clinic] = await db
    .insert(clinics)
    .values({ name: 'CityCare Clinic' })
    .returning();
  clinicId = clinic.id;
  await db
    .insert(doctorClinics)
    .values({ doctorId, clinicId, feePiastres: FEE });
  sara = await newPatient();
  omar = await newPatient();
  unverified = await newPatient(false);
});

afterAll(async () => {
  await app?.close();
  await dropTestDatabase();
});

describe('who has an inbox', () => {
  it.each([
    ['get', '/api/notifications'],
    ['get', '/api/notifications/unread-count'],
    ['post', '/api/notifications/read-all'],
  ] as const)(
    '%s %s: 401 for a guest, 403 when the email is not verified',
    async (method, path) => {
      const guest = await api()
        [method](path)
        .send({ group: 'newest' })
        .expect(401);
      expect(guest.body.code).toBe('UNAUTHENTICATED');
      expect(guest.body.details.actions).toEqual(['SIGN_IN', 'SIGN_UP']);
      const res = await api()
        [method](path)
        .set('authorization', unverified.auth)
        .send({ group: 'newest' })
        .expect(403);
      expect(res.body.code).toBe('EMAIL_NOT_VERIFIED');
    },
  );
});

describe('Newest and Old', () => {
  let reader: Patient;
  beforeAll(async () => {
    reader = await newPatient();
    await notify(reader, 'new-1h', '1 hour');
    await notify(reader, 'new-23h59m', '23 hours 59 minutes');
    await notify(reader, 'new-2h', '2 hours');
    await notify(reader, 'old-24h1m', '24 hours 1 minute');
    await notify(reader, 'old-3d', '3 days');
    await notify(reader, 'old-30d', '30 days');
  });

  it('shows both groups, newest first, split at 24 hours', async () => {
    const res = await inbox(reader).expect(200);
    expect(titles(res.body.newest)).toEqual(['new-1h', 'new-2h', 'new-23h59m']);
    expect(titles(res.body.old)).toEqual(['old-24h1m', 'old-3d', 'old-30d']);
    expect(res.body.unreadCount).toBe(6);
    expect(res.body.newest.nextCursor).toBeNull();
    expect(res.body.newest.items[0]).toEqual({
      id: expect.any(String),
      type: 'test',
      title: 'new-1h',
      body: 'new-1h body',
      params: null,
      appointmentId: null,
      questionId: null,
      isRead: false,
      createdAt: expect.any(String),
    });
  });

  it('shows one group when asked', async () => {
    const res = await inbox(reader, '?group=old').expect(200);
    expect(res.body.old.items).toHaveLength(3);
    expect(res.body.newest).toBeUndefined();
  });

  it('answers an empty inbox cleanly', async () => {
    const res = await inbox(await newPatient()).expect(200);
    expect(res.body).toEqual({
      newest: { items: [], nextCursor: null },
      old: { items: [], nextCursor: null },
      unreadCount: 0,
    });
  });
});

describe('paging', () => {
  it('walks a group page by page with no repeats and no gaps, even for the same instant', async () => {
    const reader = await newPatient();
    // 4 notifications created at the very same microsecond, 4 a microsecond apart.
    for (let i = 0; i < 4; i++) {
      await db.insert(notifications).values({
        userId: reader.id,
        type: 'test',
        title: `tie-${i}`,
        createdAt:
          sql`${'2026-01-01 10:00:00.000100+00'}::timestamptz` as unknown as Date,
      });
      await db.insert(notifications).values({
        userId: reader.id,
        type: 'test',
        title: `step-${i}`,
        createdAt:
          sql`${`2026-01-01 09:00:00.00010${i}+00`}::timestamptz` as unknown as Date,
      });
    }
    const seen: string[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const query: string = `?group=old&limit=3${cursor ? `&cursor=${cursor}` : ''}`;
      const res = await inbox(reader, query).expect(200);
      seen.push(...res.body.old.items.map((item: { id: string }) => item.id));
      cursor = res.body.old.nextCursor;
      pages++;
    } while (cursor && pages < 10);
    expect(pages).toBe(3);
    expect(seen).toHaveLength(8);
    expect(new Set(seen).size).toBe(8);
  });

  it('refuses a made-up cursor, a cursor without a group, and bad inputs', async () => {
    const cursor = await inbox(sara, '?group=old&cursor=abc').expect(400);
    expect(cursor.body.code).toBe('INVALID_CURSOR');
    const noGroup = await inbox(sara, '?cursor=abc').expect(400);
    expect(JSON.stringify(noGroup.body)).toContain('group');
    await inbox(sara, '?limit=0').expect(400);
    await inbox(sara, '?limit=51').expect(400);
    await inbox(sara, '?group=yesterday').expect(400);
    await inbox(sara, '?unknown=1').expect(400);
  });
});

describe('unread bell and "Mark all as Read"', () => {
  let patient: Patient;
  beforeAll(async () => {
    patient = await newPatient();
    await notify(patient, 'new-unread-1', '1 hour');
    await notify(patient, 'new-unread-2', '5 hours');
    await notify(patient, 'old-unread', '3 days');
    await notify(patient, 'old-read', '4 days', { read: true });
  });

  it('the Home bell reflects unread notifications, and so does the count endpoint', async () => {
    const home = await api()
      .get('/api/catalog/home')
      .set('authorization', patient.auth)
      .expect(200);
    expect(home.body.hasUnreadNotifications).toBe(true);
    const count = await api()
      .get('/api/notifications/unread-count')
      .set('authorization', patient.auth)
      .expect(200);
    expect(count.body).toEqual({ unreadCount: 3, hasUnread: true });
  });

  it('marking Newest read leaves Old exactly as it was, and repeating changes nothing', async () => {
    const first = await readAll(patient, 'newest').expect(200);
    expect(first.body).toMatchObject({
      code: 'NOTIFICATIONS_MARKED_READ',
      data: { group: 'newest', updated: 2, unreadCount: 1 },
    });
    const again = await readAll(patient, 'newest').expect(200);
    expect(again.body.data.updated).toBe(0);

    const res = await inbox(patient).expect(200);
    expect(
      res.body.newest.items.every((i: { isRead: boolean }) => i.isRead),
    ).toBe(true);
    const old = Object.fromEntries(
      res.body.old.items.map((i: { title: string; isRead: boolean }) => [
        i.title,
        i.isRead,
      ]),
    );
    expect(old).toEqual({ 'old-unread': false, 'old-read': true });
  });

  it('marking Old read finishes the job, and the bell goes quiet', async () => {
    const res = await readAll(patient, 'old').expect(200);
    expect(res.body.data).toMatchObject({ updated: 1, unreadCount: 0 });
    const home = await api()
      .get('/api/catalog/home')
      .set('authorization', patient.auth)
      .expect(200);
    expect(home.body.hasUnreadNotifications).toBe(false);
  });

  it('needs a valid group', async () => {
    await readAll(patient, 'all').expect(400);
    await api()
      .post('/api/notifications/read-all')
      .set('authorization', patient.auth)
      .send({})
      .expect(400);
  });
});

describe('privacy', () => {
  it("never shows another patient's notifications and never marks them read", async () => {
    const owner = await newPatient();
    const stranger = await newPatient();
    await notify(owner, 'owner-new', '1 hour');
    await notify(owner, 'owner-old', '3 days');

    const seen = await inbox(stranger).expect(200);
    expect(seen.body.newest.items).toEqual([]);
    expect(seen.body.old.items).toEqual([]);
    expect(seen.body.unreadCount).toBe(0);

    expect(
      (await readAll(stranger, 'newest').expect(200)).body.data.updated,
    ).toBe(0);
    expect((await readAll(stranger, 'old').expect(200)).body.data.updated).toBe(
      0,
    );
    const ownersRows = await ofUser(owner);
    expect(ownersRows.every((row) => row.readAt === null)).toBe(true);
  });
});

describe('what lands in the inbox (events)', () => {
  it('favoriting a doctor adds "Dr. [Name] has been added to favorite", once per favorite', async () => {
    const patient = await newPatient();
    const other = await newPatient();
    const put = () =>
      api()
        .put(`/api/doctors/${doctorId}/favorite`)
        .set('authorization', patient.auth)
        .expect(200);
    await put();
    const [first] = await waitForNotification(patient, 'doctor.favorited');
    expect(first.body).toBe('Dr. Omar Ahmed has been added to favorite');
    expect(first.title).toBe('Added to favorites');
    expect(first.params).toEqual({ doctorName: 'Omar Ahmed' });

    await put(); // already a favorite: no second event, no second notification
    await sleep(200);
    expect(await ofUser(patient)).toHaveLength(1);
    expect(await ofUser(other)).toHaveLength(0);

    const res = await inbox(patient).expect(200);
    expect(res.body.newest.items[0].body).toBe(
      'Dr. Omar Ahmed has been added to favorite',
    );
    expect((await inbox(other).expect(200)).body.newest.items).toEqual([]);
  });

  it('the same event twice makes one notification', async () => {
    const patient = await newPatient();
    const question = await answeredQuestion(patient);
    const event = createEvent('question.answered', {
      questionId: question.id,
      userId: patient.id,
    });
    app.get(EventBus).publish(event);
    await waitForNotification(patient, 'question.answered');

    // Forget that the bus handled it, so the consumer really sees it a second time.
    for (const key of [...redis.store.keys()]) {
      if (key.includes(':events:handled:')) redis.store.delete(key);
    }
    app.get(EventBus).publish(event);
    await sleep(300);
    expect(await ofUser(patient)).toHaveLength(1);
  });

  it('an answered question and a ready prescription reach only their patient', async () => {
    const patient = await newPatient();
    const other = await newPatient();
    const visit = await appointment(patient, '-5 hours');
    const question = await answeredQuestion(patient);
    app.get(EventBus).publish(
      createEvent('question.answered', {
        questionId: question.id,
        userId: patient.id,
      }),
    );
    app.get(EventBus).publish(
      createEvent('prescription.issued', {
        prescriptionId: '33333333-3333-4333-8333-333333333333',
        appointmentId: visit.id,
        userId: patient.id,
      }),
    );
    const [answered] = await waitForNotification(patient, 'question.answered');
    const [prescription] = await waitForNotification(
      patient,
      'prescription.issued',
    );
    expect(answered.body).toContain('answered your question');
    expect(answered.questionId).toBe(question.id); // so a tap can open it
    expect(prescription.body).toContain(
      'Your prescription from Dr. Omar Ahmed is ready',
    );
    // One consumer per event: two would write two notifications, or race for one.
    await sleep(200);
    expect(await ofUser(patient)).toHaveLength(2);
    expect(prescription.appointmentId).toBe(visit.id);
    expect(await ofUser(other)).toHaveLength(0);
  });

  it('cancelling 24 hours or more ahead tells the patient about the refund', async () => {
    const patient = await newPatient();
    const visit = await appointment(patient, '72 hours');
    await api()
      .post(`/api/appointments/${visit.id}/cancel`)
      .set('authorization', patient.auth)
      .expect(200);
    const [note] = await waitForNotification(patient, 'appointment.cancelled');
    expect(note.title).toBe('Appointment cancelled');
    expect(note.body).toContain('Dr. Omar Ahmed');
    expect(note.body).toContain('EGP 360.00');
    expect(note.body).toContain('5 to 10 business days');
    expect(note.appointmentId).toBe(visit.id);
    expect(note.params).toMatchObject({
      outcome: 'FREE_CANCELLATION',
      refundAmountPiastres: FEE,
    });
  });

  it('cancelling inside 24 hours says there is no refund', async () => {
    const patient = await newPatient();
    const visit = await appointment(patient, '6 hours');
    await api()
      .post(`/api/appointments/${visit.id}/cancel`)
      .set('authorization', patient.auth)
      .expect(200);
    const [note] = await waitForNotification(patient, 'appointment.cancelled');
    expect(note.body).toContain('No refund was issued');
    expect(note.params).toMatchObject({ outcome: 'NO_REFUND' });
  });

  it('rescheduling tells the patient the new time and clinic', async () => {
    const patient = await newPatient();
    const visit = await appointment(patient, '100 hours');
    const target = await slot('140 hours');
    await api()
      .post(`/api/appointments/${visit.id}/reschedule`)
      .set('authorization', patient.auth)
      .send({ slotId: target.id })
      .expect(200);
    const [note] = await waitForNotification(
      patient,
      'appointment.rescheduled',
    );
    expect(note.title).toBe('Appointment rescheduled');
    expect(note.body).toContain('CityCare Clinic');
    expect(note.appointmentId).toBe(visit.id);
  });
});

describe('reminders (a cancelled visit stays silent)', () => {
  const dueNow = (appointmentId: string) =>
    db.insert(appointmentReminders).values({
      appointmentId,
      remindAt: sql`now() - interval '1 minute'` as unknown as Date,
    });

  const reminderEvents = (appointmentId: string) =>
    db
      .select({ id: outboxEvents.id })
      .from(outboxEvents)
      .where(
        and(
          eq(outboxEvents.name, 'appointment.reminder_due'),
          sql`${outboxEvents.payload}->>'appointmentId' = ${appointmentId}`,
        ),
      );

  it('a reminder that is due reaches the inbox once, in Newest', async () => {
    const patient = await newPatient();
    const visit = await appointment(patient, '20 hours');
    await dueNow(visit.id);
    await app.get(RemindersService).sendDue();
    await app.get(OutboxService).deliverDue();
    const [note] = await waitForNotification(
      patient,
      'appointment.reminder_due',
    );
    expect(note.body).toMatch(
      /^Reminder: You have an appointment with Dr\. Omar Ahmed (today|tomorrow) at /,
    );

    await app.get(RemindersService).sendDue(); // checked again: still only one
    await app.get(OutboxService).deliverDue();
    await sleep(200);
    expect(
      (await ofUser(patient)).filter(
        (r) => r.type === 'appointment.reminder_due',
      ),
    ).toHaveLength(1);
    const res = await inbox(patient).expect(200);
    expect(res.body.newest.items[0].type).toBe('appointment.reminder_due');
  });

  it('cancelled before the reminder was due: no reminder, no notification', async () => {
    const patient = await newPatient();
    const visit = await appointment(patient, '72 hours');
    await dueNow(visit.id);
    await api()
      .post(`/api/appointments/${visit.id}/cancel`)
      .set('authorization', patient.auth)
      .expect(200);
    await app.get(RemindersService).sendDue();
    await app.get(OutboxService).deliverDue();
    await sleep(300);
    expect(await reminderEvents(visit.id)).toHaveLength(0);
    const types = (await ofUser(patient)).map((row) => row.type);
    expect(types).not.toContain('appointment.reminder_due');
    const [reminder] = await db
      .select()
      .from(appointmentReminders)
      .where(
        and(
          eq(appointmentReminders.appointmentId, visit.id),
          isNull(appointmentReminders.handledAt),
        ),
      );
    expect(reminder).toBeUndefined(); // it was looked at and dropped
  });

  it('moved while its reminder waited to be delivered: nothing for the old time', async () => {
    const patient = await newPatient();
    const visit = await appointment(patient, '20 hours');
    await dueNow(visit.id);
    await app.get(RemindersService).sendDue(); // the reminder is in the outbox
    await db
      .update(appointments)
      .set({ startsAt: inFuture('140 hours') as unknown as Date })
      .where(eq(appointments.id, visit.id));
    mail.sent = [];
    await app.get(OutboxService).deliverDue();
    await sleep(200);
    expect(await ofUser(patient)).toHaveLength(0);
    expect(mail.sent).toHaveLength(0);
  });
});

describe('a new booking', () => {
  it('lands in Newest with the words of the design, and lights the bell', async () => {
    const patient = await newPatient();
    const visit = await appointment(patient, '72 hours');
    await app.get(EventBus).publishAndWait(
      createEvent('appointment.booked', {
        appointmentId: visit.id,
        userId: patient.id,
        doctorId,
        clinicId,
        startsAt: visit.startsAt.toISOString(),
        paymentId: '44444444-4444-4444-8444-444444444444',
      }),
    );
    const res = await inbox(patient).expect(200);
    expect(res.body.newest.items).toHaveLength(1);
    expect(res.body.newest.items[0]).toMatchObject({
      title: 'Booking Confirmed',
      appointmentId: visit.id,
      isRead: false,
      params: { doctorName: 'Omar Ahmed', clinicName: 'CityCare Clinic' },
    });
    expect(res.body.newest.items[0].body).toMatch(
      /^Your appointment with Dr\. Omar Ahmed at CityCare Clinic on \d{1,2} \w+ \d{4} - \d{1,2}:\d{2} [AP]M has been confirmed\./,
    );
    expect(res.body.unreadCount).toBe(1);
  });
});
