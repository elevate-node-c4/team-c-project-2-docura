import { sql } from 'drizzle-orm';
import {
  check,
  index,
  integer,
  pgTable,
  text,
  uuid,
} from 'drizzle-orm/pg-core';
import { users } from './auth';
import { appointments, doctors, slots } from './catalog';
import { createdAt, timestamptz } from './column-types';

export const doctorReviews = pgTable(
  'doctor_reviews',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    doctorId: uuid('doctor_id')
      .notNull()
      .references(() => doctors.id),
    rating: integer('rating').notNull(),
    comment: text('comment').notNull(),
    publishedAt: timestamptz('published_at'),
  },
  (t) => [
    check('doctor_reviews_rating_range', sql`${t.rating} between 1 and 5`),
    index('doctor_reviews_public')
      .on(t.doctorId, t.publishedAt, t.id)
      .where(sql`${t.publishedAt} is not null`),
  ],
);

export const slotHolds = pgTable(
  'slot_holds',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    slotId: uuid('slot_id')
      .notNull()
      .references(() => slots.id),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    feePiastres: integer('fee_piastres').notNull(),
    createdAt: createdAt(),
    expiresAt: timestamptz('expires_at').notNull(),
    extendedAt: timestamptz('extended_at'),
    closedAt: timestamptz('closed_at'),
    closeReason: text('close_reason', {
      enum: ['expired', 'released', 'consumed'],
    }),
  },
  (t) => [
    check('slot_holds_nonnegative_fee', sql`${t.feePiastres} >= 0`),
    check('slot_holds_valid_expiry', sql`${t.expiresAt} > ${t.createdAt}`),
    check(
      'slot_holds_valid_close',
      sql`(${t.closedAt} is null and ${t.closeReason} is null) or
    (${t.closedAt} is not null and coalesce(${t.closeReason} in ('expired', 'released', 'consumed'), false))`,
    ),
    index('slot_holds_by_slot')
      .on(t.slotId, t.expiresAt)
      .where(sql`${t.closedAt} is null`),
    index('slot_holds_due')
      .on(t.expiresAt)
      .where(sql`${t.closedAt} is null`),
  ],
);

/**
 * One reminder per appointment (BOOK-4). It is checked again when it is due, so a
 * cancelled appointment sends nothing. Rescheduling (BOOK-7) only changes remind_at.
 */
export const appointmentReminders = pgTable(
  'appointment_reminders',
  {
    appointmentId: uuid('appointment_id')
      .primaryKey()
      .references(() => appointments.id),
    remindAt: timestamptz('remind_at').notNull(),
    // Filled in when the reminder was sent, or skipped (the appointment was cancelled).
    handledAt: timestamptz('handled_at'),
    createdAt: createdAt(),
  },
  (t) => [
    index('appointment_reminders_due')
      .on(t.remindAt)
      .where(sql`${t.handledAt} is null`),
  ],
);
