/**
 * My Bookings, automatic completion, no-shows and prescriptions (BOOK-5).
 * Stripe is a fake (support/fake-payment-provider.ts); the database is real.
 *
 * Every test makes its own patient, doctor and appointments, so the order doesn't matter.
 */
import './support/test-env';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import PDFDocument from 'pdfkit';
import sharp from 'sharp';
import request from 'supertest';
import type { App } from 'supertest/types';
import { AppModule } from '../src/app.module';
import { OutboxService } from '../src/common/events/outbox';
import { type Database, DRIZZLE } from '../src/database/database.module';
import {
  appointments,
  cities,
  clinics,
  doctorClinics,
  doctors,
  governorates,
  notifications,
  outboxEvents,
  prescriptions,
  refunds,
  slots,
  specialties,
  users,
} from '../src/database/schema';
import { MailService } from '../src/mail/mail.module';
import { SessionsService } from '../src/modules/auth/sessions.service';
import { AppointmentLifecycleService } from '../src/modules/booking/appointment-lifecycle.service';
import { CardProvider } from '../src/modules/payment/card-provider';
import { PaymentProvider } from '../src/modules/payment/payment-provider';
import { pdfBytes } from '../src/modules/prescription/prescription-file';
import { REDIS } from '../src/redis/redis.module';
import { FakeCardProvider } from './support/fake-card-provider';
import { FakePaymentProvider } from './support/fake-payment-provider';
import { FakeRedis } from './support/fake-redis';
import { dropTestDatabase, resetTestDatabase } from './support/test-database';

const FEE = 30000; // 300 EGP in piasters

let app: INestApplication<App>;
let db: Database;
let specialtyId: string;
let cityId: string;
let pdf: Buffer;
let photo: Buffer;

// ---------- Small helpers ----------

type Patient = { id: string; auth: string };
type Listing = { doctorId: string; clinicId: string };
type Card = {
  id: string;
  startsAt: string;
  status: string;
  actions: { type: string; enabled: boolean }[];
  doctor: { id: string; name: string; photoUrl: string; specialty: string };
  clinic: { id: string; name: string; area: string | null };
  refund: Record<string, unknown> | null;
};
type Page = {
  tab: string;
  bookings: Card[];
  pagination: { total: number; totalPages: number };
};

let counter = 0;
const api = () => request(app.getHttpServer());

async function newPatient(emailVerified = true): Promise<Patient> {
  const [user] = await db
    .insert(users)
    .values({
      name: 'Sara Ali',
      email: `patient-${++counter}@example.test`,
      phone: '01012345678',
      gender: 'female',
      passwordHash: 'test',
      emailVerifiedAt: emailVerified ? new Date() : null,
    })
    .returning();
  const session = await app
    .get(SessionsService)
    .start(db, { id: user.id, emailVerified });
  return { id: user.id, auth: `Bearer ${session.accessToken}` };
}

async function newListing(): Promise<Listing> {
  const [doctor] = await db
    .insert(doctors)
    .values({
      name: 'Ahmed Mohamed',
      photoUrl: 'https://example.test/ahmed.jpg',
      specialtyId,
      verifiedAt: new Date(),
    })
    .returning();
  const [clinic] = await db
    .insert(clinics)
    .values({ name: 'Al Shifa Clinic', cityId })
    .returning();
  const listing = { doctorId: doctor.id, clinicId: clinic.id };
  await db.insert(doctorClinics).values({ ...listing, feePiastres: FEE });
  return listing;
}

/** An appointment `hours` from now. A negative number is in the past. */
async function newAppointment(
  patient: Patient,
  status: string,
  hours: number,
  more: Partial<typeof appointments.$inferInsert> = {},
) {
  const listing = more.doctorId ? {} : await newListing();
  const [appointment] = await db
    .insert(appointments)
    .values({
      ...(listing as Listing),
      userId: patient.id,
      status,
      startsAt: new Date(Date.now() + hours * 3_600_000),
      feePiastres: FEE,
      ...more,
    })
    .returning();
  return appointment;
}

const get = (patient: Patient, path: string) =>
  api().get(path).set('authorization', patient.auth);
const post = (patient: Patient, path: string, body: object = {}) =>
  api().post(path).set('authorization', patient.auth).send(body);

async function openTab(patient: Patient, query = ''): Promise<Page> {
  const response = await get(patient, `/api/appointments${query}`).expect(200);
  return (response.body as { data: Page }).data;
}

async function openCard(patient: Patient, id: string): Promise<Card> {
  const response = await get(patient, `/api/appointments/${id}`).expect(200);
  return (response.body as { data: Card }).data;
}

const idsOf = (page: Page) => page.bookings.map(({ id }) => id);
const statusOf = async (id: string) =>
  (await db.select().from(appointments).where(eq(appointments.id, id)))[0]
    .status;
const completePast = () => app.get(AppointmentLifecycleService).completePast();

/** What the clinic's back office does. `key: null` sends no key. */
const admin = (
  path: string,
  key: string | null = process.env.ADMIN_API_KEY!,
) => {
  const call = api().post(`/api/admin/appointments/${path}`);
  return key === null ? call : call.set('x-admin-key', key);
};
const upload = (appointmentId: string, file: Buffer = pdf, name = 'file.pdf') =>
  admin(`${appointmentId}/prescription`).attach('file', file, name);

async function newPrescription(file = pdf) {
  const patient = await newPatient();
  const { id } = await newAppointment(patient, 'completed', -48);
  await upload(id, file).expect(201);
  return { patient, id };
}

const askLink = (patient: Patient, id: string, format = 'pdf') =>
  post(patient, `/api/appointments/${id}/prescription/download-link`, {
    format,
  });

async function newLink(patient: Patient, id: string, format = 'pdf') {
  const response = await askLink(patient, id, format).expect(200);
  return (response.body as { data: { url: string; expiresAt: string } }).data;
}

const eventsOf = (name: string, appointmentId: string) =>
  db
    .select()
    .from(outboxEvents)
    .where(
      and(
        eq(outboxEvents.name, name),
        sql`${outboxEvents.payload}->>'appointmentId' = ${appointmentId}`,
      ),
    );

async function deliverEvents() {
  const deadline = Date.now() + 10_000;
  for (;;) {
    await app.get(OutboxService).deliverDue();
    const waiting = await db
      .select({ id: outboxEvents.id })
      .from(outboxEvents)
      .where(isNull(outboxEvents.deliveredAt));
    if (!waiting.length) return;
    if (Date.now() > deadline) throw new Error('Waited too long');
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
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
    .useValue(new FakePaymentProvider())
    .overrideProvider(MailService)
    .useValue({ send: () => Promise.resolve() })
    .compile();
  app = module.createNestApplication({ rawBody: true, logger: false });
  await app.init();
  db = app.get<Database>(DRIZZLE);

  const [specialty] = await db
    .insert(specialties)
    .values({ name: 'Cardiology' })
    .returning();
  specialtyId = specialty.id;
  const [governorate] = await db
    .insert(governorates)
    .values({ name: 'Cairo' })
    .returning();
  const [city] = await db
    .insert(cities)
    .values({ name: 'Maadi', governorateId: governorate.id })
    .returning();
  cityId = city.id;

  const document = new PDFDocument({ size: 'A5' });
  document.text('Test prescription');
  pdf = await pdfBytes(document);
  photo = await sharp({
    create: { width: 60, height: 80, channels: 3, background: '#c00000' },
  })
    .png()
    .toBuffer();
});

afterEach(() => jest.restoreAllMocks());

afterAll(async () => {
  await app?.close();
  await dropTestDatabase();
});

// ---------- The tests ----------

describe('who can open My Bookings', () => {
  const id = randomUUID();

  it.each([
    ['get', '/api/appointments'],
    ['get', `/api/appointments/${id}`],
    ['post', `/api/appointments/${id}/prescription/download-link`],
    ['get', `/api/appointments/${id}/prescription/file`],
  ] as const)(
    '%s %s: 401 for a guest, 403 when the email is not verified',
    async (method, path) => {
      const guest = await api()[method](path).expect(401);
      expect(guest.body.code).toBe('UNAUTHENTICATED');
      const { auth } = await newPatient(false);
      const unverified = await api()
        [method](path)
        .set('authorization', auth)
        .expect(403);
      expect(unverified.body.code).toBe('EMAIL_NOT_VERIFIED');
    },
  );

  it("never shows another patient's appointment", async () => {
    const [owner, other] = [await newPatient(), await newPatient()];
    const { id } = await newAppointment(owner, 'confirmed', 72);
    expect(idsOf(await openTab(owner))).toEqual([id]);
    expect(idsOf(await openTab(other))).toEqual([]);

    const theirs = await get(other, `/api/appointments/${id}`).expect(404);
    const unknown = await get(other, `/api/appointments/${randomUUID()}`);
    expect(theirs.body.code).toBe('APPOINTMENT_NOT_FOUND');
    expect(theirs.body).toEqual(unknown.body);
  });
});

describe('the tabs', () => {
  it('each tab shows its own appointments, with the buttons of their status', async () => {
    const patient = await newPatient();
    const upcoming = await newAppointment(patient, 'confirmed', 72);
    const completed = await newAppointment(patient, 'completed', -48);
    const cancelled = await newAppointment(patient, 'cancelled', 96);
    const noShow = await newAppointment(patient, 'no_show', -96);
    await newAppointment(patient, 'pending_payment', 120); // not a booking yet

    const all = await openTab(patient);
    expect(all.bookings.map((b) => [b.id, b.status, b.actions])).toEqual([
      [cancelled.id, 'cancelled', [{ type: 'RE_BOOK', enabled: true }]],
      [
        upcoming.id,
        'upcoming',
        [
          { type: 'CANCEL', enabled: true },
          { type: 'RESCHEDULE', enabled: true },
        ],
      ],
      [
        completed.id,
        'completed',
        [{ type: 'DOWNLOAD_PRESCRIPTION', enabled: false }],
      ],
      [noShow.id, 'no_show', []],
    ]);
    expect(all.pagination).toMatchObject({ total: 4 });

    const tab = async (name: string) =>
      idsOf(await openTab(patient, `?tab=${name}`));
    expect(await tab('all')).toHaveLength(4);
    expect(await tab('upcoming')).toEqual([upcoming.id]);
    expect(await tab('completed')).toEqual([completed.id]);
    expect(await tab('cancelled')).toEqual([cancelled.id]);
  });

  it('a card shows the time, doctor, specialty, clinic and area', async () => {
    const patient = await newPatient();
    const { id, startsAt, doctorId, clinicId } = await newAppointment(
      patient,
      'confirmed',
      72,
    );
    const expected = {
      id,
      startsAt: startsAt.toISOString(),
      status: 'upcoming',
      doctor: {
        id: doctorId,
        name: 'Ahmed Mohamed',
        photoUrl: 'https://example.test/ahmed.jpg',
        specialty: 'Cardiology',
      },
      clinic: { id: clinicId, name: 'Al Shifa Clinic', area: 'Maadi' },
      refund: null,
    };
    expect((await openTab(patient)).bookings).toEqual([
      expect.objectContaining(expected),
    ]);
    expect(await openCard(patient, id)).toMatchObject(expected);
  });

  it.each(['all', 'upcoming', 'completed', 'cancelled'])(
    'an empty %s tab has the message of the empty screen',
    async (tab) => {
      const response = await get(
        await newPatient(),
        `/api/appointments?tab=${tab}`,
      ).expect(200);
      expect(response.headers['cache-control']).toBe('no-store');
      expect(response.body).toEqual({
        code: 'NO_BOOKINGS',
        message: 'you have no appointments yet! Start booking appointments',
        data: {
          tab,
          bookings: [],
          pagination: { page: 1, limit: 10, total: 0, totalPages: 0 },
        },
      });
    },
  );

  it('pages never repeat or skip an appointment, also at the same time', async () => {
    const patient = await newPatient();
    const startsAt = new Date(Date.now() + 72 * 3_600_000);
    for (let i = 0; i < 4; i++) {
      await newAppointment(patient, 'cancelled', 0, { startsAt });
    }
    const newest = await newAppointment(patient, 'cancelled', 200);

    const pages = [1, 2, 3, 4].map((page) =>
      openTab(patient, `?tab=cancelled&limit=2&page=${page}`),
    );
    const [first, second, third, afterLast] = await Promise.all(pages);
    expect(first.pagination).toEqual({
      page: 1,
      limit: 2,
      total: 5,
      totalPages: 3,
    });
    expect(idsOf(first)[0]).toBe(newest.id);
    const seen = [first, second, third].flatMap(idsOf);
    expect(seen).toHaveLength(5);
    expect(new Set(seen).size).toBe(5);
    expect(idsOf(afterLast)).toEqual([]);
  });

  it.each(['tab=no_show', 'page=0', 'limit=51', 'status=cancelled'])(
    'refuses ?%s',
    async (query) => {
      const response = await get(
        await newPatient(),
        `/api/appointments?${query}`,
      ).expect(400);
      expect(response.body.code).toBe('VALIDATION_FAILED');
    },
  );
});

describe('the buttons', () => {
  const rescheduleOf = async (hours: number, more = {}) => {
    const patient = await newPatient();
    const { id } = await newAppointment(patient, 'confirmed', hours, more);
    const { actions } = await openCard(patient, id);
    return actions.find(({ type }) => type === 'RESCHEDULE')?.enabled;
  };

  it('Reschedule is grey in the last 24 hours, and after one reschedule', async () => {
    expect(await rescheduleOf(25)).toBe(true);
    expect(await rescheduleOf(23)).toBe(false);
    expect(await rescheduleOf(72, { rescheduleCount: 1 })).toBe(false);
  });

  it('a cancelled card shows that the money is on its way', async () => {
    const patient = await newPatient();
    const { id } = await newAppointment(patient, 'confirmed', 72);
    await post(patient, `/api/appointments/${id}/cancel`).expect(200);

    const card = await openCard(patient, id);
    expect(card.status).toBe('cancelled');
    expect(card.refund).toEqual({
      status: 'pending',
      amountPiastres: FEE,
      currency: 'EGP',
      expectedBusinessDays: { min: 5, max: 10 },
    });

    await db
      .update(refunds)
      .set({ status: 'settled' })
      .where(eq(refunds.appointmentId, id));
    expect((await openCard(patient, id)).refund).toMatchObject({
      status: 'settled',
      expectedBusinessDays: null,
    });
  });

  it('Re-Book makes a new appointment and leaves the cancelled one alone', async () => {
    const patient = await newPatient();
    const old = await newAppointment(patient, 'cancelled', 72);
    const card = await openCard(patient, old.id);

    // The app opens the booking screen with the doctor and clinic of the card.
    const { doctorId, clinicId, startsAt } = old;
    await db.insert(slots).values({
      doctorId,
      clinicId,
      startsAt,
      endsAt: new Date(startsAt.getTime() + 1_800_000),
    });
    const day = startsAt.toLocaleDateString('en-CA', {
      timeZone: 'Africa/Cairo',
    });
    const schedule = await get(
      patient,
      `/api/doctors/${card.doctor.id}/clinics/${card.clinic.id}/availability?date=${day}`,
    ).expect(200);
    const { groups } = schedule.body as {
      groups: Record<string, { id: string; available: boolean }[]>;
    };
    const [slot] = Object.values(groups).flat();
    expect(slot.available).toBe(true);

    const hold = await post(patient, '/api/booking/holds', {
      slotId: slot.id,
      expectedFeePiastres: FEE,
    }).expect(201);
    const paid = await post(patient, '/api/payment/checkout', {
      holdId: (hold.body as { id: string }).id,
      paymentMethodId: `pm_visa_${++counter}`,
    })
      .set('idempotency-key', randomUUID())
      .expect(200);
    const newId = (paid.body as { data: { appointment: { id: string } } }).data
      .appointment.id;

    expect(newId).not.toBe(old.id);
    expect(idsOf(await openTab(patient, '?tab=upcoming'))).toEqual([newId]);
    expect(idsOf(await openTab(patient, '?tab=cancelled'))).toEqual([old.id]);
    const [unchanged] = await db
      .select()
      .from(appointments)
      .where(eq(appointments.id, old.id));
    expect(unchanged).toEqual(old);
  });

  it('keeps the names when the doctor stops working, with Re-Book in grey', async () => {
    const patient = await newPatient();
    const { id, doctorId, clinicId } = await newAppointment(
      patient,
      'cancelled',
      -48,
    );
    await db
      .update(doctors)
      .set({ active: false, verifiedAt: null })
      .where(eq(doctors.id, doctorId));
    await db
      .update(clinics)
      .set({ active: false })
      .where(eq(clinics.id, clinicId));

    const { bookings } = await openTab(patient, '?tab=cancelled');
    expect(bookings).toHaveLength(1);
    expect(bookings[0]).toMatchObject({
      id,
      doctor: { name: 'Ahmed Mohamed' },
      clinic: { name: 'Al Shifa Clinic' },
      actions: [{ type: 'RE_BOOK', enabled: false }],
    });
  });
});

describe('an appointment completes by itself', () => {
  it('is in Completed as soon as its time comes, and the job saves it', async () => {
    const patient = await newPatient();
    const { id } = await newAppointment(patient, 'confirmed', -0.01);

    expect(await statusOf(id)).toBe('confirmed'); // the job did not run yet
    expect(idsOf(await openTab(patient, '?tab=upcoming'))).toEqual([]);
    expect(idsOf(await openTab(patient, '?tab=completed'))).toEqual([id]);
    expect((await openCard(patient, id)).status).toBe('completed');

    await completePast();
    expect(await statusOf(id)).toBe('completed');
    expect(idsOf(await openTab(patient, '?tab=completed'))).toEqual([id]);
    const home = await get(patient, '/api/catalog/home').expect(200);
    expect(home.body.recentVisit).toMatchObject({ id });
  });

  it('changes nothing else', async () => {
    const patient = await newPatient();
    const others = [
      await newAppointment(patient, 'confirmed', 0.1),
      await newAppointment(patient, 'cancelled', -1),
      await newAppointment(patient, 'no_show', -1),
      await newAppointment(patient, 'pending_payment', -1),
    ];
    await completePast();
    for (const { id, status } of others) {
      expect(await statusOf(id)).toBe(status);
      expect(await eventsOf('appointment.completed', id)).toHaveLength(0);
    }
  });

  it('two copies of the job complete each appointment once', async () => {
    const patient = await newPatient();
    const past = [];
    for (let i = 1; i <= 5; i++) {
      past.push(await newAppointment(patient, 'confirmed', -i));
    }
    await Promise.all([completePast(), completePast(), completePast()]);
    await completePast();
    for (const { id } of past) {
      expect(await statusOf(id)).toBe('completed');
      expect(await eventsOf('appointment.completed', id)).toHaveLength(1);
    }
  });

  it('a completed visit can not be cancelled or moved any more', async () => {
    const patient = await newPatient();
    const { id } = await newAppointment(patient, 'confirmed', -1);
    await completePast();
    const cancel = await post(patient, `/api/appointments/${id}/cancel`);
    expect(cancel.status).toBe(409);
    expect(cancel.body.code).toBe('APPOINTMENT_COMPLETED');
  });
});

describe('the admin key', () => {
  it.each([
    ['no key', null],
    ['a wrong key', 'wrong'],
  ])('refuses %s, and changes nothing', async (_name, key) => {
    const patient = await newPatient();
    const { id } = await newAppointment(patient, 'completed', -48);
    for (const path of [`${id}/no-show`, `${id}/prescription`]) {
      const response = await admin(path, key)
        .set('authorization', patient.auth) // a patient is not an admin
        .expect(401);
      expect(response.body.code).toBe('ADMIN_KEY_INVALID');
    }
    expect(await statusOf(id)).toBe('completed');
  });
});

describe('a no-show', () => {
  it('is final, has no refund, and is not a completed visit', async () => {
    const patient = await newPatient();
    const { id } = await newAppointment(patient, 'confirmed', -1);
    await completePast();

    await admin(`${id}/no-show`).expect(200);
    await admin(`${id}/no-show`).expect(200); // again: nothing happens
    await completePast();
    expect(await statusOf(id)).toBe('no_show');

    expect(idsOf(await openTab(patient, '?tab=completed'))).toEqual([]);
    const [card] = (await openTab(patient)).bookings;
    expect(card).toMatchObject({
      status: 'no_show',
      actions: [],
      refund: null,
    });

    const cancel = await post(patient, `/api/appointments/${id}/cancel`);
    expect(cancel.body.code).toBe('APPOINTMENT_NO_SHOW');
    const file = await upload(id);
    expect(file.body.code).toBe('APPOINTMENT_NOT_COMPLETED');
    const money = await db
      .select()
      .from(refunds)
      .where(eq(refunds.appointmentId, id));
    expect(money).toHaveLength(0);
  });

  it('is refused before the visit, after a cancellation, and with a prescription', async () => {
    const patient = await newPatient();
    const future = await newAppointment(patient, 'confirmed', 1);
    const cancelled = await newAppointment(patient, 'cancelled', -1);
    const { id: withFile } = await newPrescription();
    for (const id of [future.id, cancelled.id, withFile]) {
      const response = await admin(`${id}/no-show`).expect(409);
      expect(response.body.code).toBe('NO_SHOW_NOT_ALLOWED');
    }
    await admin(`${randomUUID()}/no-show`).expect(404);
  });
});

describe('adding a prescription', () => {
  it('turns the button blue and tells the patient once', async () => {
    const patient = await newPatient();
    const { id } = await newAppointment(patient, 'completed', -48);
    const before = await openCard(patient, id);
    expect(before.actions).toEqual([
      { type: 'DOWNLOAD_PRESCRIPTION', enabled: false },
    ]);

    const response = await upload(id).expect(201);
    expect(response.body.code).toBe('PRESCRIPTION_ISSUED');
    const after = await openCard(patient, id);
    expect(after.actions).toEqual([
      { type: 'DOWNLOAD_PRESCRIPTION', enabled: true },
    ]);

    await deliverEvents();
    const inbox = await db
      .select()
      .from(notifications)
      .where(eq(notifications.userId, patient.id));
    expect(inbox).toHaveLength(1);
    expect(inbox[0]).toMatchObject({
      type: 'prescription.issued',
      appointmentId: id,
      title: 'Prescription ready',
      body: 'Your prescription from Dr. Ahmed Mohamed is ready. You can download it from My Bookings.',
    });
  });

  it('works in the first minute, before the job saved "completed"', async () => {
    const patient = await newPatient();
    const { id } = await newAppointment(patient, 'confirmed', -0.01);
    await upload(id).expect(201);
    await newLink(patient, id);
  });

  it.each([
    ['confirmed', 72],
    ['cancelled', -48],
  ])('is refused for a %s appointment', async (status, hours) => {
    const { id } = await newAppointment(await newPatient(), status, hours);
    const response = await upload(id).expect(409);
    expect(response.body.code).toBe('APPOINTMENT_NOT_COMPLETED');
  });

  it('happens once, also when two files come at the same moment', async () => {
    const { id } = await newAppointment(await newPatient(), 'completed', -48);
    const answers = await Promise.all([upload(id), upload(id, photo)]);
    expect(answers.map(({ status }) => status).sort()).toEqual([201, 409]);
    const refused = answers.find(({ status }) => status === 409);
    expect(refused?.body.code).toBe('PRESCRIPTION_ALREADY_ISSUED');
    expect(await eventsOf('prescription.issued', id)).toHaveLength(1);
  });

  it('refuses a missing, wrong or big file, and an unknown appointment', async () => {
    const { id } = await newAppointment(await newPatient(), 'completed', -48);
    const missing = await admin(`${id}/prescription`).expect(400);
    expect(missing.body.code).toBe('PRESCRIPTION_FILE_REQUIRED');

    // The name says PDF, but the file is something else.
    const wrong = await upload(id, Buffer.from('MZ a program'), 'x.pdf');
    expect(wrong.status).toBe(422);
    expect(wrong.body.code).toBe('PRESCRIPTION_FILE_NOT_ACCEPTED');

    const big = await upload(id, Buffer.alloc(5 * 1024 * 1024 + 1)).expect(413);
    expect(big.body.code).toBe('PAYLOAD_TOO_LARGE');

    const unknown = await upload(randomUUID()).expect(404);
    expect(unknown.body.code).toBe('APPOINTMENT_NOT_FOUND');
    const saved = await db
      .select({ id: prescriptions.id })
      .from(prescriptions)
      .where(eq(prescriptions.appointmentId, id));
    expect(saved).toHaveLength(0);
  });
});

describe('downloading a prescription', () => {
  it('as a PDF: the same file that was uploaded', async () => {
    const { patient, id } = await newPrescription();
    const link = await newLink(patient, id, 'pdf');
    const minutes = (Date.parse(link.expiresAt) - Date.now()) / 60_000;
    expect(minutes).toBeGreaterThan(4.9);
    expect(minutes).toBeLessThanOrEqual(5);

    const file = await get(patient, link.url).buffer().expect(200);
    expect(file.headers).toMatchObject({
      'content-type': 'application/pdf',
      'content-disposition': 'attachment; filename="prescription.pdf"',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    });
    expect((file.body as Buffer).equals(pdf)).toBe(true);
  });

  it('as an image, also when a PDF was uploaded', async () => {
    const { patient, id } = await newPrescription();
    const { url } = await newLink(patient, id, 'image');
    const file = await get(patient, url).expect(200);
    expect(file.headers['content-type']).toBe('image/jpeg');
    expect(file.headers['content-disposition']).toContain('prescription.jpg');
    const picture = await sharp(file.body as Buffer).metadata();
    expect(picture.format).toBe('jpeg');
  });

  it('as a PDF, also when a photo was uploaded', async () => {
    const { patient, id } = await newPrescription(photo);
    const { url } = await newLink(patient, id, 'pdf');
    const file = await get(patient, url).buffer().expect(200);
    expect((file.body as Buffer).subarray(0, 5).toString()).toBe('%PDF-');
  });

  it("a link sent to someone else doesn't work", async () => {
    const { patient, id } = await newPrescription();
    const { url } = await newLink(patient, id);

    const other = await newPatient();
    const stranger = await get(other, url).expect(404);
    expect(stranger.body.code).toBe('PRESCRIPTION_NOT_FOUND');
    await api().get(url).expect(401); // opened in a browser, not signed in
    const asked = await askLink(other, id).expect(404);
    expect(asked.body.code).toBe('PRESCRIPTION_NOT_FOUND');

    await get(patient, url).expect(200); // the owner can still use it
  });

  it("a link can't be changed, for example to another visit or a later time", async () => {
    const { patient, id } = await newPrescription();
    const { id: secondId } = await newAppointment(patient, 'completed', -96);
    await upload(secondId).expect(201);
    const { url } = await newLink(patient, id, 'pdf');
    const changed = [
      url.replace(id, secondId),
      url.replace('format=pdf', 'format=image'),
      url.replace(/expires=(\d+)/, (_, time) => `expires=${Number(time) + 1}`),
      url.replace(/signature=.*/, 'signature=abc'),
    ];
    for (const wrong of changed) {
      expect(wrong).not.toBe(url);
      const response = await get(patient, wrong).expect(404);
      expect(response.body.code).toBe('PRESCRIPTION_NOT_FOUND');
    }
  });

  it('a link stops working after 5 minutes, and a new one works', async () => {
    const { patient, id } = await newPrescription();
    const { url } = await newLink(patient, id);
    const later = Date.now() + 6 * 60_000;
    jest.spyOn(Date, 'now').mockReturnValue(later);
    const response = await get(patient, url).expect(410);
    expect(response.body.code).toBe('DOWNLOAD_LINK_EXPIRED');
    await get(patient, (await newLink(patient, id)).url).expect(200);
  });

  it('answers 404 when there is no prescription, and 400 for another format', async () => {
    const patient = await newPatient();
    const { id } = await newAppointment(patient, 'completed', -48);
    const none = await askLink(patient, id).expect(404);
    expect(none.body.code).toBe('PRESCRIPTION_NOT_FOUND');
    const word = await askLink(patient, id, 'docx').expect(400);
    expect(word.body.code).toBe('VALIDATION_FAILED');
  });
});
