import { sql } from 'drizzle-orm';
import {
  check,
  index,
  integer,
  pgTable,
  text,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';
import { appointments } from './catalog';
import { createdAt, timestamptz } from './column-types';

/**
 * The refund lifecycle, separate from the appointment status (BR-26):
 * `pending` (expect 5-10 business days) -> `settled` or `failed`.
 * One refund per appointment: the unique constraint is what guarantees that two
 * simultaneous cancellations can never issue the money back twice.
 */
export const refunds = pgTable(
  'refunds',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    appointmentId: uuid('appointment_id')
      .notNull()
      .references(() => appointments.id),
    // Integer piastres, never floating point.
    amountPiastres: integer('amount_piastres').notNull(),
    status: text('status', { enum: ['pending', 'settled', 'failed'] })
      .notNull()
      .default('pending'),
    providerReference: text('provider_reference'),
    createdAt: createdAt(),
    settledAt: timestamptz('settled_at'),
  },
  (t) => [
    unique('refunds_one_per_appointment').on(t.appointmentId),
    check('refunds_positive_amount', sql`${t.amountPiastres} > 0`),
    check(
      'refunds_status',
      sql`${t.status} in ('pending', 'settled', 'failed')`,
    ),
    index('refunds_by_status').on(t.status, t.createdAt),
  ],
);
