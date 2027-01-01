import { sql } from 'drizzle-orm';
import { index, jsonb, pgTable, text, uuid } from 'drizzle-orm/pg-core';
import { timestamptz } from './column-types';

/**
 * Events waiting to be delivered (the "transactional outbox", requirements §2.2).
 *
 * An event is saved here in the same transaction as the change it describes, so the
 * two can't get out of step: no appointment without its event, and no event for an
 * appointment that was rolled back. OutboxService delivers them afterwards.
 */
export const outboxEvents = pgTable(
  'outbox_events',
  {
    id: uuid('id').primaryKey(), // the eventId
    name: text('name').notNull(), // e.g. "appointment.booked"
    payload: jsonb('payload').notNull(),
    correlationId: text('correlation_id').notNull(),
    occurredAt: timestamptz('occurred_at').notNull(),
    // When it may be delivered (again). Moved forward while someone is delivering it.
    availableAt: timestamptz('available_at').notNull().defaultNow(),
    deliveredAt: timestamptz('delivered_at'),
  },
  (t) => [
    index('outbox_events_waiting')
      .on(t.availableAt)
      .where(sql`${t.deliveredAt} is null`),
  ],
);
