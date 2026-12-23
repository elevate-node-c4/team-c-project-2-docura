import {
  Global,
  Injectable,
  Logger,
  Module,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import { and, asc, eq, inArray, isNull, lte, sql } from 'drizzle-orm';
import {
  type Database,
  InjectDb,
  type Transaction,
} from '../../database/database.module';
import { outboxEvents } from '../../database/schema';
import { runWithCorrelationId } from './correlation-id';
import { type DomainEvent, EventBus } from './event-bus';

const POLL_INTERVAL_MS = 2_000;
const BATCH_SIZE = 20;
/** If the app stops in the middle of a delivery, the event is delivered again after this. */
const RETRY_AFTER_MINUTES = 5;

/**
 * For events that must not be lost, like "appointment.booked".
 *
 * 1. add() saves the event in the same transaction as the change it describes.
 * 2. Every 2 seconds, deliverDue() gives the waiting events to the EventBus.
 *
 * Several copies of the app can run at the same time: SKIP LOCKED gives each waiting
 * event to only one of them.
 */
@Injectable()
export class OutboxService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(OutboxService.name);
  private timer?: NodeJS.Timeout;

  constructor(
    @InjectDb() private readonly db: Database,
    private readonly events: EventBus,
  ) {}

  async add(tx: Transaction, event: DomainEvent): Promise<void> {
    await tx.insert(outboxEvents).values({
      id: event.eventId,
      name: event.name,
      payload: event.payload,
      correlationId: event.correlationId,
      occurredAt: new Date(event.occurredAt),
    });
  }

  onModuleInit() {
    // A slow email does not hold up the next events: each round takes new ones.
    this.timer = setInterval(() => {
      this.deliverDue().catch(() =>
        this.logger.warn('Could not read the waiting events'),
      );
    }, POLL_INTERVAL_MS);
    this.timer.unref();
  }

  onModuleDestroy() {
    clearInterval(this.timer);
  }

  async deliverDue(): Promise<void> {
    const due = await this.takeDue();
    await Promise.all(due.map((event) => this.deliver(event)));
  }

  /** Takes the next events and moves their time forward, so nobody else takes them. */
  private takeDue() {
    return this.db.transaction(async (tx) => {
      const waiting = await tx
        .select({ id: outboxEvents.id })
        .from(outboxEvents)
        .where(
          and(
            isNull(outboxEvents.deliveredAt),
            lte(outboxEvents.availableAt, sql`now()`),
          ),
        )
        .orderBy(asc(outboxEvents.occurredAt))
        .limit(BATCH_SIZE)
        .for('update', { skipLocked: true });
      if (!waiting.length) return [];

      return tx
        .update(outboxEvents)
        .set({
          availableAt: sql`now() + make_interval(mins => ${RETRY_AFTER_MINUTES})`,
        })
        .where(
          inArray(
            outboxEvents.id,
            waiting.map(({ id }) => id),
          ),
        )
        .returning();
    });
  }

  private async deliver(row: typeof outboxEvents.$inferSelect): Promise<void> {
    await runWithCorrelationId(row.correlationId, () =>
      this.events.publishAndWait({
        eventId: row.id,
        name: row.name,
        occurredAt: row.occurredAt.toISOString(),
        correlationId: row.correlationId,
        payload: row.payload,
      }),
    );
    await this.db
      .update(outboxEvents)
      .set({ deliveredAt: sql`now()` })
      .where(eq(outboxEvents.id, row.id));
  }
}

@Global()
@Module({ providers: [OutboxService], exports: [OutboxService] })
export class OutboxModule {}
