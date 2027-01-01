import { Injectable, Logger } from '@nestjs/common';
import { and, asc, count, desc, eq, type SQL, sql } from 'drizzle-orm';
import { createEvent } from '../../../common/events/event-bus';
import { OutboxService } from '../../../common/events/outbox';
import { type Database, InjectDb } from '../../../database/database.module';
import { doctorQuestions, specialties, users } from '../../../database/schema';
import { isEmergency } from '../emergency';
import type {
  AskDoctorDto,
  MyQuestionsDto,
  WaitingQuestionsDto,
} from './ask-doctor.dto';
import { AskDoctorErrors } from './ask-doctor.errors';
import {
  type EmergencyDetectedEvent,
  type QuestionAnsweredEvent,
  QuestionEventNames,
} from './ask-doctor.events';
import { DISCLAIMER, URGENT_CARE } from './ask-doctor.texts';
import { HealthCipher } from './health-cipher';
import { hideIdentity } from './hide-identity';
import { olderThan } from './question-deadlines';

/** What is inside the encrypted `question` column. */
type QuestionText = Omit<AskDoctorDto, 'specialtyId'>;

@Injectable()
export class AskDoctorService {
  private readonly logger = new Logger(AskDoctorService.name);

  constructor(
    @InjectDb() private readonly db: Database,
    private readonly outbox: OutboxService,
    private readonly cipher: HealthCipher,
  ) {}

  // ---------- The patient ----------

  async ask(userId: string, { specialtyId, ...text }: AskDoctorDto) {
    const [specialty] = await this.db
      .select({ id: specialties.id })
      .from(specialties)
      .where(eq(specialties.id, specialtyId));
    if (!specialty) throw AskDoctorErrors.specialtyNotFound();

    const emergency = isEmergency(`${text.concern} ${text.symptoms}`);
    const question = this.cipher.encrypt(JSON.stringify(text));

    const id = await this.db.transaction(async (tx) => {
      const [saved] = await tx
        .insert(doctorQuestions)
        .values({
          userId,
          specialtyId,
          question,
          status: emergency ? 'emergency' : 'pending',
        })
        .returning({ id: doctorQuestions.id });
      if (emergency) {
        const event: EmergencyDetectedEvent = createEvent(
          QuestionEventNames.emergencyDetected,
          { questionId: saved.id },
        );
        await this.outbox.add(tx, event);
      }
      return saved.id;
    });

    return emergency
      ? {
          code: 'EMERGENCY_GUIDANCE',
          message: URGENT_CARE.message,
          data: await this.find(userId, id),
        }
      : {
          code: 'QUESTION_SUBMITTED',
          message:
            'Your question was sent. A doctor will answer within 24 hours.',
          data: await this.find(userId, id),
        };
  }

  async list(userId: string, { page, limit }: MyQuestionsDto) {
    const mine = eq(doctorQuestions.userId, userId);
    const [rows, pagination] = await Promise.all([
      this.rows(mine)
        .orderBy(desc(doctorQuestions.createdAt), asc(doctorQuestions.id))
        .limit(limit)
        .offset((page - 1) * limit),
      this.pagination(mine, page, limit),
    ]);
    return {
      code: pagination.total > 0 ? 'QUESTIONS_FOUND' : 'NO_QUESTIONS',
      message:
        pagination.total > 0
          ? 'Your questions'
          : 'You have not asked a question yet',
      data: { questions: rows.map((row) => this.toPatient(row)), pagination },
    };
  }

  async one(userId: string, questionId: string) {
    return {
      code: 'QUESTION_FOUND',
      message: 'Your question',
      data: await this.find(userId, questionId),
    };
  }

  /** Deletes the row, so the question, its answer and its notifications are gone. */
  async delete(userId: string, questionId: string) {
    const deleted = await this.db
      .delete(doctorQuestions)
      .where(ownQuestion(userId, questionId))
      .returning({ id: doctorQuestions.id });
    if (!deleted.length) throw AskDoctorErrors.notFound();
    return {
      code: 'QUESTION_DELETED',
      message: 'Your question was deleted',
      data: { id: questionId },
    };
  }

  // ---------- The doctor ----------

  /** The questions that wait for an answer, oldest first. Never shows who asked. */
  async waiting({ specialtyId, page, limit }: WaitingQuestionsDto) {
    const waiting = and(
      eq(doctorQuestions.status, 'pending'),
      specialtyId ? eq(doctorQuestions.specialtyId, specialtyId) : undefined,
    );
    const [rows, pagination] = await Promise.all([
      this.rows(waiting)
        .orderBy(asc(doctorQuestions.createdAt), asc(doctorQuestions.id))
        .limit(limit)
        .offset((page - 1) * limit),
      this.pagination(waiting, page, limit),
    ]);
    return { questions: rows.map((row) => this.toDoctor(row)), pagination };
  }

  async answer(questionId: string, answer: string) {
    const encrypted = this.cipher.encrypt(answer);

    await this.db.transaction(async (tx) => {
      const [question] = await tx
        .select({
          status: doctorQuestions.status,
          userId: doctorQuestions.userId,
        })
        .from(doctorQuestions)
        .where(eq(doctorQuestions.id, questionId))
        .for('update');
      if (!question) throw AskDoctorErrors.notFound();
      if (question.status !== 'pending') {
        throw AskDoctorErrors.alreadyAnswered();
      }

      await tx
        .update(doctorQuestions)
        .set({
          status: 'answered',
          answer: encrypted,
          answeredAt: sql`now()`,
        })
        .where(eq(doctorQuestions.id, questionId));
      const event: QuestionAnsweredEvent = createEvent(
        QuestionEventNames.answered,
        { questionId, userId: question.userId },
      );
      await this.outbox.add(tx, event);
    });
    this.logger.log(`Admin: question ${questionId} was answered`);
    return { id: questionId, status: 'answered' };
  }

  // ---------- Helpers ----------

  private async find(userId: string, questionId: string) {
    const [row] = await this.rows(ownQuestion(userId, questionId));
    if (!row) throw AskDoctorErrors.notFound();
    return this.toPatient(row);
  }

  private rows(where: SQL | undefined) {
    return this.db
      .select({
        id: doctorQuestions.id,
        status: doctorQuestions.status,
        specialty: { id: specialties.id, name: specialties.name },
        question: doctorQuestions.question,
        answer: doctorQuestions.answer,
        answeredAt: doctorQuestions.answeredAt,
        askedAt: doctorQuestions.createdAt,
        escalated: sql<boolean>`${olderThan('20 hours')}`,
        overdue: sql<boolean>`${olderThan('24 hours')}`,
        patientName: users.name,
      })
      .from(doctorQuestions)
      .innerJoin(specialties, eq(specialties.id, doctorQuestions.specialtyId))
      .innerJoin(users, eq(users.id, doctorQuestions.userId))
      .where(where);
  }

  private async pagination(
    where: SQL | undefined,
    page: number,
    limit: number,
  ) {
    const [{ total }] = await this.db
      .select({ total: count() })
      .from(doctorQuestions)
      .where(where);
    return { page, limit, total, totalPages: Math.ceil(total / limit) };
  }

  private toPatient(row: QuestionRow) {
    const { id, status, specialty, askedAt, answer, answeredAt } = row;
    return {
      id,
      status,
      specialty,
      ...this.readQuestion(row),
      askedAt,
      answer: answer && { text: this.cipher.decrypt(answer), answeredAt },
      urgentCare: status === 'emergency' ? URGENT_CARE : null,
      // After 24 hours without an answer: a shortcut to the doctors of this specialty.
      bookDoctor:
        status === 'pending' && row.overdue
          ? {
              specialtyId: specialty.id,
              path: `/api/catalog/doctors?specialtyId=${specialty.id}`,
            }
          : null,
      disclaimer: DISCLAIMER,
    };
  }

  private toDoctor(row: QuestionRow) {
    const { id, specialty, askedAt, escalated, patientName } = row;
    const { concern, symptoms, gender, age } = this.readQuestion(row);
    return {
      id,
      specialty,
      concern: hideIdentity(concern, patientName),
      symptoms: hideIdentity(symptoms, patientName),
      gender,
      age,
      askedAt,
      escalated,
    };
  }

  private readQuestion(row: QuestionRow): QuestionText {
    return JSON.parse(this.cipher.decrypt(row.question)) as QuestionText;
  }
}

type QuestionRow = Awaited<ReturnType<AskDoctorService['rows']>>[number];

const ownQuestion = (userId: string, questionId: string) =>
  and(eq(doctorQuestions.id, questionId), eq(doctorQuestions.userId, userId));
