import { sql } from 'drizzle-orm';
import { check, index, pgEnum, pgTable, text, uuid } from 'drizzle-orm/pg-core';
import { users } from './auth';
import { specialties } from './catalog';
import { createdAt, timestamptz } from './column-types';

export const questionStatusEnum = pgEnum('question_status', [
  'pending',
  'answered',
  'emergency', // got urgent-care instructions at once, so no doctor has to answer it
]);

/**
 * Ask a Doctor (ENG-2). `question` and `answer` are medical, so they are encrypted
 * (HealthCipher). `question` holds the concern, the symptoms, the gender and the age.
 */
export const doctorQuestions = pgTable(
  'doctor_questions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    specialtyId: uuid('specialty_id')
      .notNull()
      .references(() => specialties.id),
    status: questionStatusEnum('status').notNull().default('pending'),
    question: text('question').notNull(),
    answer: text('answer'),
    answeredAt: timestamptz('answered_at'),
    escalatedAt: timestamptz('escalated_at'), // no answer after 20 hours
    overdueAt: timestamptz('overdue_at'), // no answer after 24 hours
    createdAt: createdAt(),
  },
  (t) => [
    index('doctor_questions_by_user').on(t.userId, t.createdAt),
    index('doctor_questions_by_status').on(t.status, t.createdAt),
    index('doctor_questions_by_time').on(t.createdAt),
    check(
      'doctor_questions_answered',
      sql`(${t.status} = 'answered') = (${t.answer} IS NOT NULL AND ${t.answeredAt} IS NOT NULL)`,
    ),
  ],
);
