import { sql } from 'drizzle-orm';
import {
  check,
  index,
  pgTable,
  smallint,
  text,
  uuid,
} from 'drizzle-orm/pg-core';
import { users } from './auth';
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
