import { sql } from 'drizzle-orm';
import {
  check,
  index,
  integer,
  pgTable,
  smallint,
  text,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';
import { users } from './auth';
import { slotHolds } from './booking';
import { appointments } from './catalog';
import { createdAt, timestamptz } from './column-types';

/**
 * Each user's customer at the payment provider (Stripe). A saved card has to belong
 * to a customer there, so the user gets one the first time they save a card.
 */
export const paymentCustomers = pgTable('payment_customers', {
  userId: uuid('user_id')
    .primaryKey()
    .references(() => users.id),
  providerRef: text('provider_ref').notNull().unique(), // e.g. "cus_..."
  createdAt: createdAt(),
});

/**
 * A saved card (BOOK-3). Only what the Payment Method screen shows, plus the
 * provider's id for the card. The card number and CCV never reach DOCURA (BR-13):
 * the phone app sends them straight to Stripe.
 *
 * Deleting a card only fills in deleted_at, so past payments can still show it.
 */
export const paymentCards = pgTable(
  'payment_cards',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    providerRef: text('provider_ref').notNull().unique(), // e.g. "pm_..."
    brand: text('brand').notNull(), // visa, mastercard, ...
    last4: text('last4').notNull(),
    holderName: text('holder_name').notNull(),
    expiryMonth: smallint('expiry_month').notNull(),
    expiryYear: smallint('expiry_year').notNull(),
    createdAt: createdAt(),
    deletedAt: timestamptz('deleted_at'),
  },
  (t) => [
    check('payment_cards_last4_digits', sql`${t.last4} ~ '^[0-9]{4}$'`),
    check('payment_cards_expiry_month', sql`${t.expiryMonth} between 1 and 12`),
    check(
      'payment_cards_expiry_year',
      sql`${t.expiryYear} between 2000 and 2100`,
    ),
    // The Payment Method screen lists a user's cards that are not deleted.
    index('payment_cards_by_user')
      .on(t.userId, t.createdAt)
      .where(sql`${t.deletedAt} is null`),
  ],
);

/**
 * One payment for one slot hold (BOOK-4). The row is saved before Stripe is asked for
 * money, so there is never a charge we don't know about.
 *
 *   processing ──► succeeded         booked: appointment_id is filled in
 *       │  ▲
 *       ▼  │
 *   requires_action                  the bank asks the patient to confirm (3-D Secure)
 *
 *   processing / requires_action ──► failed      not charged, the slot is free again
 *   charged but not bookable ──► refunding ──► refunded
 */
export const payments = pgTable(
  'payments',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    // Unique: a hold can be paid only once. This is what stops a double charge.
    holdId: uuid('hold_id')
      .notNull()
      .unique()
      .references(() => slotHolds.id),
    idempotencyKey: text('idempotency_key').notNull(),
    cardId: uuid('card_id').references(() => paymentCards.id), // empty for a one-time card
    amountPiastres: integer('amount_piastres').notNull(), // the fee locked on the hold
    status: text('status', {
      enum: [
        'processing',
        'requires_action',
        'succeeded',
        'failed',
        'refunding',
        'refunded',
      ],
    })
      .notNull()
      .default('processing'),
    providerRef: text('provider_ref').unique(), // e.g. "pi_..."
    failureCode: text('failure_code'),
    // Copied here, so the booking still shows its card after the card is deleted.
    cardBrand: text('card_brand'),
    cardLast4: text('card_last4'),
    appointmentId: uuid('appointment_id')
      .unique()
      .references(() => appointments.id),
    createdAt: createdAt(),
    updatedAt: timestamptz('updated_at')
      .notNull()
      .defaultNow()
      .$onUpdate(() => sql`now()`),
  },
  (t) => [
    unique('payments_one_per_key').on(t.userId, t.idempotencyKey),
    check('payments_nonnegative_amount', sql`${t.amountPiastres} >= 0`),
    check(
      'payments_booked_when_succeeded',
      sql`(${t.status} = 'succeeded') = (${t.appointmentId} is not null)`,
    ),
    // The payments the reconciler still has to finish.
    index('payments_unfinished')
      .on(t.updatedAt)
      .where(
        sql`${t.status} in ('processing', 'requires_action', 'refunding')`,
      ),
  ],
);
