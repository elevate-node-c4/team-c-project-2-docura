import { sql } from 'drizzle-orm';
import {
  check,
  index,
  jsonb,
  pgTable,
  smallint,
  text,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { users } from './auth';
import { createdAt, timestamptz } from './column-types';

export interface BookingIntent {
  doctorId: string;
  clinicId: string;
  startsAt: string;
}

export interface ConversationMessage {
  role: 'user' | 'assistant';
  content: string;
}

export const guestSessions = pgTable('guest_sessions', {
  id: uuid('id').primaryKey().defaultRandom(),
  deviceId: uuid('device_id').notNull().defaultRandom(),
  tokenHash: text('token_hash').notNull().unique(),
  expiresAt: timestamptz('expires_at').notNull(),
  claimedAt: timestamptz('claimed_at'),
  bookingIntent: jsonb('booking_intent').$type<BookingIntent>(),
  createdAt: createdAt(),
});

export const recentSearches = pgTable(
  'recent_searches',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    guestId: uuid('guest_id').references(() => guestSessions.id, {
      onDelete: 'cascade',
    }),
    userId: uuid('user_id').references(() => users.id, { onDelete: 'cascade' }),
    term: text('term').notNull(),
    normalizedTerm: text('normalized_term').notNull(),
    searchedAt: timestamptz('searched_at').notNull().defaultNow(),
  },
  (t) => [
    check(
      'recent_searches_one_owner',
      sql`num_nonnulls(${t.guestId}, ${t.userId}) = 1`,
    ),
    uniqueIndex('recent_searches_guest_term').on(t.guestId, t.normalizedTerm),
    uniqueIndex('recent_searches_user_term').on(t.userId, t.normalizedTerm),
    index('recent_searches_guest_recent').on(
      t.guestId,
      t.searchedAt.desc(),
      t.id.desc(),
    ),
    index('recent_searches_user_recent').on(
      t.userId,
      t.searchedAt.desc(),
      t.id.desc(),
    ),
  ],
);

export const aiConversations = pgTable(
  'ai_conversations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    guestId: uuid('guest_id').references(() => guestSessions.id, {
      onDelete: 'cascade',
    }),
    userId: uuid('user_id').references(() => users.id, { onDelete: 'cascade' }),
    messages: jsonb('messages').$type<ConversationMessage[]>().notNull(),
    createdAt: createdAt(),
    updatedAt: timestamptz('updated_at').notNull().defaultNow(),
  },
  (t) => [
    check(
      'ai_conversations_one_owner',
      sql`num_nonnulls(${t.guestId}, ${t.userId}) = 1`,
    ),
    index('ai_conversations_guest_updated').on(t.guestId, t.updatedAt),
    index('ai_conversations_user_updated').on(t.userId, t.updatedAt),
  ],
);

export const guestPromotionOutbox = pgTable(
  'guest_promotion_outbox',
  {
    id: uuid('id').primaryKey(),
    guestId: uuid('guest_id')
      .notNull()
      .unique()
      .references(() => guestSessions.id, {
        onDelete: 'cascade',
      }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, {
        onDelete: 'cascade',
      }),
    correlationId: text('correlation_id').notNull(),
    attempts: smallint('attempts').notNull().default(0),
    availableAt: timestamptz('available_at').notNull().defaultNow(),
    processedAt: timestamptz('processed_at'),
    failedAt: timestamptz('failed_at'),
    createdAt: createdAt(),
  },
  (t) => [
    index('guest_promotion_outbox_pending')
      .on(t.availableAt, t.createdAt)
      .where(sql`${t.processedAt} IS NULL AND ${t.failedAt} IS NULL`),
  ],
);
