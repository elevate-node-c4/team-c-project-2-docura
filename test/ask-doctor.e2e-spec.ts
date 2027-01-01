/**
 * Ask a Doctor (ENG-2): the anonymous question, the emergency check, the doctor's answer,
 * the 20 and 24 hour limits, and deleting. The database is real.
 *
 * Every test makes its own patient, so the order doesn't matter.
 */
import './support/test-env';
import type { INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import type { App } from 'supertest/types';
import { AppModule } from '../src/app.module';
import { OutboxService } from '../src/common/events/outbox';
import { type Database, DRIZZLE } from '../src/database/database.module';
import {
  doctorQuestions,
  notifications,
  outboxEvents,
  specialties,
  users,
} from '../src/database/schema';
import { MailService } from '../src/mail/mail.module';
import { QuestionDeadlinesService } from '../src/modules/assistant/ask-doctor/question-deadlines.service';
import { SessionsService } from '../src/modules/auth/sessions.service';
import { REDIS } from '../src/redis/redis.module';
import { FakeRedis } from './support/fake-redis';
import { dropTestDatabase, resetTestDatabase } from './support/test-database';

const QUESTIONS = '/api/ask-doctor/questions';
const DISCLAIMER =
  'The answers are not intended for diagnoses, treatment or prescription. For these, Please consult a doctor';

let app: INestApplication<App>;
let db: Database;
let specialtyId: string;
let otherSpecialtyId: string;

// ---------- Small helpers ----------

type Patient = { id: string; auth: string };
type Question = {
  id: string;
  status: string;
  specialty: { id: string; name: string };
  concern: string;
  symptoms: string;
  gender: string;
  age: number;
  askedAt: string;
  answer: { text: string; answeredAt: string } | null;
  urgentCare: { phone: string } | null;
  bookDoctor: { specialtyId: string; path: string } | null;
  disclaimer: string;
};
type Reply = { code: string; message: string; data: Question };
type Page = {
  questions: (Question & { escalated: boolean })[];
  pagination: { total: number; totalPages: number };
};

let counter = 0;
const api = () => request(app.getHttpServer());

async function newPatient(name = 'Sara Ali', verified = true) {
  const [user] = await db
    .insert(users)
    .values({
      name,
      email: `patient-${++counter}@example.test`,
      phone: '01012345678',
      gender: 'female',
      passwordHash: 'test',
      emailVerifiedAt: verified ? new Date() : null,
    })
    .returning();
  const session = await app
    .get(SessionsService)
    .start(db, { id: user.id, emailVerified: verified });
  return { id: user.id, auth: `Bearer ${session.accessToken}` };
}

const form = (changes: object = {}) => ({
  specialtyId,
  concern: 'Knee pain',
  symptoms: 'My knee hurts when I climb the stairs.',
  gender: 'female',
  age: 30,
  ...changes,
});

const ask = (patient: Patient, changes: object = {}) =>
  api().post(QUESTIONS).set('authorization', patient.auth).send(form(changes));

async function newQuestion(patient: Patient, changes: object = {}) {
  const response = await ask(patient, changes).expect(201);
  return (response.body as Reply).data;
}

const open = (patient: Patient, id: string) =>
  api().get(`${QUESTIONS}/${id}`).set('authorization', patient.auth);

async function read(patient: Patient, id: string): Promise<Question> {
  const response = await open(patient, id).expect(200);
  return (response.body as Reply).data;
}

async function list(patient: Patient, query = ''): Promise<Page> {
  const response = await api()
    .get(`${QUESTIONS}${query}`)
    .set('authorization', patient.auth)
    .expect(200);
  return (response.body as { data: Page }).data;
}

const remove = (patient: Patient, id: string) =>
  api().delete(`${QUESTIONS}/${id}`).set('authorization', patient.auth);

/** What the doctors use. */
const KEY = process.env.ADMIN_API_KEY!;
const answer = (id: string, text = 'Rest your knee and see a doctor.') =>
  api()
    .post(`/api/admin/questions/${id}/answer`)
    .set('x-admin-key', KEY)
    .send({ answer: text });
async function waiting(query = '?limit=50'): Promise<Page> {
  const response = await api()
    .get(`/api/admin/questions${query}`)
    .set('x-admin-key', KEY)
    .expect(200);
  return (response.body as { data: Page }).data;
}
const inQueue = async (id: string) =>
  (await waiting()).questions.find((question) => question.id === id);

/** Moves the question back in time, as if it was asked `hours` ago. */
const askedHoursAgo = (id: string, hours: number) =>
  db
    .update(doctorQuestions)
    .set({ createdAt: sql`now() - ${hours} * interval '1 hour'` })
    .where(eq(doctorQuestions.id, id));
const checkDeadlines = () => app.get(QuestionDeadlinesService).check();

const notificationsOf = (patient: Patient) =>
  db.select().from(notifications).where(eq(notifications.userId, patient.id));
const eventsOf = (name: string, questionId: string) =>
  db
    .select()
    .from(outboxEvents)
    .where(
      and(
        eq(outboxEvents.name, name),
        sql`${outboxEvents.payload}->>'questionId' = ${questionId}`,
      ),
    );

async function deliverEvents() {
  const deadline = Date.now() + 10_000;
  for (;;) {
    await app.get(OutboxService).deliverDue();
    const left = await db
      .select({ id: outboxEvents.id })
      .from(outboxEvents)
      .where(isNull(outboxEvents.deliveredAt));
    if (!left.length) return;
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
    .overrideProvider(MailService)
    .useValue({ send: () => Promise.resolve() })
    .compile();
  app = module.createNestApplication({ rawBody: true, logger: false });
  await app.init();
  db = app.get<Database>(DRIZZLE);

  const saved = await db
    .insert(specialties)
    .values([{ name: 'Orthopedics' }, { name: 'Dermatology' }])
    .returning();
  [specialtyId, otherSpecialtyId] = saved.map(({ id }) => id);
});

afterEach(() => jest.restoreAllMocks());

afterAll(async () => {
  await app?.close();
  await dropTestDatabase();
});

// ---------- The tests ----------

describe('asking a question', () => {
  it('saves it as pending, and the patient can follow it', async () => {
    const patient = await newPatient();
    const response = await ask(patient).expect(201);
    const { code, message, data } = response.body as Reply;

    expect({ code, message }).toEqual({
      code: 'QUESTION_SUBMITTED',
      message: 'Your question was sent. A doctor will answer within 24 hours.',
    });
    expect(data).toMatchObject({
      status: 'pending',
      specialty: { id: specialtyId, name: 'Orthopedics' },
      concern: 'Knee pain',
      symptoms: 'My knee hurts when I climb the stairs.',
      gender: 'female',
      age: 30,
      answer: null,
      urgentCare: null,
      bookDoctor: null,
      disclaimer: DISCLAIMER,
    });
    expect(await read(patient, data.id)).toEqual(data);
    expect((await list(patient)).questions).toEqual([data]);
  });

  it('accepts exactly 50 and 250 characters, and removes spaces around', async () => {
    const patient = await newPatient();
    const question = await newQuestion(patient, {
      concern: `  ${'ع'.repeat(50)}  `,
      symptoms: 's'.repeat(250),
      gender: 'Male',
    });
    expect(question.concern).toBe('ع'.repeat(50));
    expect(question.symptoms).toHaveLength(250);
    expect(question.gender).toBe('male');
  });

  it.each([
    ['specialtyId', undefined, 'This field is required'],
    ['specialtyId', 'heart', 'Invalid value'],
    ['concern', undefined, 'This field is required'],
    ['concern', '   ', 'This field is required'],
    ['concern', 'c'.repeat(51), 'Please use 50 characters or less'],
    ['symptoms', undefined, 'This field is required'],
    ['symptoms', 's'.repeat(251), 'Please use 250 characters or less'],
    ['gender', undefined, 'This field is required'],
    ['gender', 'other', 'Invalid value'],
    ['age', undefined, 'This field is required'],
    ['age', 'thirty', 'Invalid value'],
    ['age', 0, 'Please enter an age between 1 and 120'],
    ['age', 121, 'Please enter an age between 1 and 120'],
    ['age', 30.5, 'Please enter an age between 1 and 120'],
  ])('refuses %s = %p on that field', async (field, value, message) => {
    const patient = await newPatient();
    const response = await ask(patient, { [field]: value }).expect(400);
    expect(response.body).toMatchObject({
      code: 'VALIDATION_FAILED',
      errors: [{ field, message }],
    });
    expect((await list(patient)).questions).toEqual([]);
  });

  it('shows all the wrong fields at once', async () => {
    const response = await api()
      .post(QUESTIONS)
      .set('authorization', (await newPatient()).auth)
      .send({})
      .expect(400);
    const { errors } = response.body as { errors: { field: string }[] };
    expect(errors.map(({ field }) => field).sort()).toEqual([
      'age',
      'concern',
      'gender',
      'specialtyId',
      'symptoms',
    ]);
  });

  it('refuses a speciality that does not exist', async () => {
    const patient = await newPatient();
    const response = await ask(patient, { specialtyId: randomUUID() }).expect(
      400,
    );
    expect(response.body).toMatchObject({
      code: 'SPECIALTY_NOT_FOUND',
      errors: [{ field: 'specialtyId' }],
    });
  });

  it('sends a guest to sign in, and needs a verified email', async () => {
    const guest = await api().post('/api/auth/guest').expect(201);
    const { guestToken } = guest.body as { guestToken: string };
    for (const headers of [{}, { 'x-guest-token': guestToken }]) {
      const response = await api()
        .post(QUESTIONS)
        .set(headers)
        .send(form())
        .expect(401);
      expect(response.body).toMatchObject({
        code: 'UNAUTHENTICATED',
        details: { actions: ['SIGN_IN', 'SIGN_UP'] },
      });
    }
    await ask(await newPatient('Sara Ali', false)).expect(403);
  });

  it('is encrypted in the database', async () => {
    const patient = await newPatient();
    const { id } = await newQuestion(patient);
    await answer(id, 'Put ice on your knee').expect(201);

    const [row] = await db
      .select()
      .from(doctorQuestions)
      .where(eq(doctorQuestions.id, id));
    const saved = [row.question, row.answer]
      .map((text) => text + Buffer.from(text!, 'base64').toString('utf8'))
      .join();
    expect(saved).not.toMatch(/knee|stairs|female|ice/i);
  });

  it('answers 503 and saves nothing without HEALTH_DATA_SECRET', async () => {
    const patient = await newPatient();
    jest.spyOn(app.get(ConfigService), 'get').mockReturnValue(undefined);
    const response = await ask(patient).expect(503);
    expect(response.body).toMatchObject({ code: 'ASK_DOCTOR_NOT_CONFIGURED' });
    jest.restoreAllMocks();
    expect((await list(patient)).questions).toEqual([]);
  });
});

describe('an emergency', () => {
  it.each([
    [{ symptoms: 'Severe chest pain and I can’t breathe' }],
    [{ concern: 'I want to end my life' }],
    [{ symptoms: 'ألم شديد في الصدر ومش قادر أتنفس' }],
  ])('gets urgent-care instructions at once: %j', async (changes) => {
    const patient = await newPatient();
    const response = await ask(patient, changes).expect(201);
    const { code, message, data } = response.body as Reply;

    expect(code).toBe('EMERGENCY_GUIDANCE');
    expect(message).toContain('Call an ambulance on 123');
    expect(data).toMatchObject({
      status: 'emergency',
      urgentCare: { title: 'This may be an emergency', phone: '123' },
    });
    expect((await read(patient, data.id)).urgentCare).not.toBeNull();
  });

  it('never waits in the 24-hour queue, and is saved for the audit log', async () => {
    const patient = await newPatient();
    const { id } = await newQuestion(patient, { symptoms: 'severe bleeding' });
    await askedHoursAgo(id, 30);
    await checkDeadlines();
    await deliverEvents();

    expect(await inQueue(id)).toBeUndefined();
    expect(await notificationsOf(patient)).toEqual([]);
    expect((await read(patient, id)).bookDoctor).toBeNull();
    await answer(id).expect(409);

    const events = await eventsOf('question.emergency_detected', id);
    expect(events.map(({ payload }) => payload)).toEqual([{ questionId: id }]);
  });
});

describe('the doctor', () => {
  it('sees the question, but never who asked it', async () => {
    const patient = await newPatient('Sara Ali');
    const { id } = await newQuestion(patient, {
      concern: 'I am Sara and my knee hurts',
      symptoms: 'Call me on 01012345678 or sara@example.test',
    });
    const question = await inQueue(id);
    expect(Object.keys(question!).sort()).toEqual([
      'age',
      'askedAt',
      'concern',
      'escalated',
      'gender',
      'id',
      'specialty',
      'symptoms',
    ]);
    expect(question).toMatchObject({
      concern: 'I am [hidden] and my knee hurts',
      symptoms: 'Call me on [hidden] or [hidden]',
      gender: 'female',
      age: 30,
    });
    expect(JSON.stringify(question)).not.toContain(patient.id);
    // The patient still sees what they wrote.
    expect((await read(patient, id)).concern).toContain('Sara');
  });

  it('sees the oldest first, per speciality, in pages', async () => {
    const patient = await newPatient();
    const first = await newQuestion(patient, { specialtyId: otherSpecialtyId });
    const second = await newQuestion(patient, {
      specialtyId: otherSpecialtyId,
    });
    await newQuestion(patient);

    const query = `?specialtyId=${otherSpecialtyId}`;
    const all = await waiting(query);
    expect(all.questions.map(({ id }) => id)).toEqual([first.id, second.id]);
    const page = await waiting(`${query}&limit=1&page=2`);
    expect(page.questions.map(({ id }) => id)).toEqual([second.id]);
    expect(page.pagination).toMatchObject({ total: 2, totalPages: 2 });
  });

  it('answers, and the patient gets one notification and the disclaimer', async () => {
    const patient = await newPatient();
    const { id } = await newQuestion(patient);
    const response = await answer(id, ' Rest for a week. ').expect(201);
    expect(response.body).toMatchObject({
      code: 'QUESTION_ANSWERED',
      data: { id, status: 'answered' },
    });
    await deliverEvents();
    await deliverEvents();

    const question = await read(patient, id);
    expect(question).toMatchObject({
      status: 'answered',
      answer: { text: 'Rest for a week.' },
      disclaimer: DISCLAIMER,
    });
    expect(question.answer!.answeredAt).toEqual(expect.any(String));
    expect(await inQueue(id)).toBeUndefined();

    const sent = await notificationsOf(patient);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      type: 'question.answered',
      title: 'Your question was answered',
      questionId: id,
    });
    // Notifications are not encrypted, so they must not say what it is about.
    expect(sent[0].body).not.toMatch(/knee|rest|orthopedics/i);
  });

  it('can answer only once, also when two doctors answer together', async () => {
    const patient = await newPatient();
    const { id } = await newQuestion(patient);
    const replies = await Promise.all([answer(id, 'One'), answer(id, 'Two')]);
    expect(replies.map(({ status }) => status).sort()).toEqual([201, 409]);
    const refused = replies.find(({ status }) => status === 409);
    expect(refused!.body).toMatchObject({ code: 'QUESTION_ALREADY_ANSWERED' });
    expect(await eventsOf('question.answered', id)).toHaveLength(1);
  });

  it('needs the admin key, and an answer with text', async () => {
    const patient = await newPatient();
    const { id } = await newQuestion(patient);
    const path = `/api/admin/questions/${id}/answer`;
    const refused = { code: 'ADMIN_KEY_INVALID' };
    for (const headers of [
      {},
      { authorization: patient.auth },
      { 'x-admin-key': 'wrong' },
    ]) {
      const queue = await api().get('/api/admin/questions').set(headers);
      expect(queue.status).toBe(401);
      expect(queue.body).toMatchObject(refused);
      const reply = await api().post(path).set(headers).send({ answer: 'x' });
      expect(reply.status).toBe(401);
      expect(reply.body).toMatchObject(refused);
    }
    await answer(id, '  ').expect(400);
    await answer(id, 'a'.repeat(2001)).expect(400);
    await answer(randomUUID()).expect(404);
    expect((await read(patient, id)).status).toBe('pending');
  });
});

describe('the 24-hour promise', () => {
  it('does nothing before 20 hours', async () => {
    const patient = await newPatient();
    const { id } = await newQuestion(patient);
    await askedHoursAgo(id, 19.9);
    await checkDeadlines();
    expect(await eventsOf('question.escalated', id)).toEqual([]);
    expect((await inQueue(id))!.escalated).toBe(false);
  });

  it('after 20 hours it tells the team once, and not the patient', async () => {
    const patient = await newPatient();
    const { id } = await newQuestion(patient);
    await askedHoursAgo(id, 20.1);
    await Promise.all([checkDeadlines(), checkDeadlines()]);
    await checkDeadlines();
    await deliverEvents();

    expect(await eventsOf('question.escalated', id)).toHaveLength(1);
    expect((await inQueue(id))!.escalated).toBe(true);
    expect(await notificationsOf(patient)).toEqual([]);
    expect((await read(patient, id)).bookDoctor).toBeNull();
  });

  it('after 24 hours it tells the patient once, and offers a doctor', async () => {
    const patient = await newPatient();
    const { id } = await newQuestion(patient);
    await askedHoursAgo(id, 24.1);
    await Promise.all([checkDeadlines(), checkDeadlines()]);
    await checkDeadlines();
    await deliverEvents();

    const sent = await notificationsOf(patient);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ type: 'question.overdue', questionId: id });

    const { status, bookDoctor } = await read(patient, id);
    expect(status).toBe('pending');
    expect(bookDoctor).toEqual({
      specialtyId,
      path: `/api/catalog/doctors?specialtyId=${specialtyId}`,
    });
    await api().get(bookDoctor!.path).expect(200);

    // A late answer is still welcome.
    await answer(id).expect(201);
    expect((await read(patient, id)).bookDoctor).toBeNull();
  });

  it('stays quiet when a doctor already answered', async () => {
    const patient = await newPatient();
    const { id } = await newQuestion(patient);
    await answer(id).expect(201);
    await askedHoursAgo(id, 30);
    await checkDeadlines();
    await deliverEvents();
    const types = (await notificationsOf(patient)).map(({ type }) => type);
    expect(types).toEqual(['question.answered']);
  });
});

describe('private and deletable', () => {
  it('another patient can not see, list or delete it', async () => {
    const [owner, other] = [await newPatient(), await newPatient()];
    const { id } = await newQuestion(owner);
    for (const call of [open, remove]) {
      const response = await call(other, id).expect(404);
      expect(response.body).toMatchObject({ code: 'QUESTION_NOT_FOUND' });
    }
    expect((await list(other)).questions).toEqual([]);
    expect((await read(owner, id)).id).toBe(id);
  });

  it('deletes the question, its answer and its notification for good', async () => {
    const patient = await newPatient();
    const kept = await newQuestion(patient);
    const { id } = await newQuestion(patient);
    await answer(id).expect(201);
    await deliverEvents();
    expect(await notificationsOf(patient)).toHaveLength(1);

    const response = await remove(patient, id).expect(200);
    expect(response.body).toMatchObject({ code: 'QUESTION_DELETED' });

    await open(patient, id).expect(404);
    await remove(patient, id).expect(404);
    await answer(id).expect(404);
    expect((await list(patient)).questions).toEqual([kept]);
    expect(await notificationsOf(patient)).toEqual([]);
    const rows = await db
      .select()
      .from(doctorQuestions)
      .where(eq(doctorQuestions.id, id));
    expect(rows).toEqual([]);
  });

  it('sends no notification for a question that was deleted in between', async () => {
    const patient = await newPatient();
    const { id } = await newQuestion(patient);
    await answer(id).expect(201);
    await remove(patient, id).expect(200);
    await deliverEvents();
    expect(await notificationsOf(patient)).toEqual([]);
  });

  it('deletes questions after 12 months, and not before', async () => {
    const patient = await newPatient();
    const old = await newQuestion(patient);
    const newer = await newQuestion(patient);
    await askedHoursAgo(old.id, 367 * 24);
    await askedHoursAgo(newer.id, 360 * 24);
    await checkDeadlines();
    const left = (await list(patient)).questions.map(({ id }) => id);
    expect(left).toEqual([newer.id]);
  });

  it('shows the newest first, in pages', async () => {
    const patient = await newPatient();
    const empty = await api()
      .get(QUESTIONS)
      .set('authorization', patient.auth)
      .expect(200);
    expect(empty.body).toMatchObject({ code: 'NO_QUESTIONS' });

    const ids: string[] = [];
    for (let i = 0; i < 3; i++) ids.unshift((await newQuestion(patient)).id);
    const first = await list(patient, '?limit=2');
    const second = await list(patient, '?limit=2&page=2');
    expect([...first.questions, ...second.questions].map((q) => q.id)).toEqual(
      ids,
    );
    expect(first.pagination).toMatchObject({ total: 3, totalPages: 2 });
  });
});

it('Home shows where to ask, and the disclaimer', async () => {
  const response = await api().get('/api/catalog/home').expect(200);
  const { askADoctor } = response.body as { askADoctor: object };
  expect(askADoctor).toMatchObject({
    title: 'Have a medical question?',
    path: QUESTIONS,
    disclaimer: DISCLAIMER,
  });
});
