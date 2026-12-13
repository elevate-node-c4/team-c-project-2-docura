
import {
  Injectable,
  Logger,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import { and, asc, eq, isNull, sql } from 'drizzle-orm';
import { runWithCorrelationId } from '../../common/events/correlation-id';
import { createEvent, EventBus } from '../../common/events/event-bus';
import {
  type Database,
  InjectDb,
  type Transaction,
} from '../../database/database.module';
import {
  type BookingIntent,
  guestPromotionOutbox,
  guestSessions,
} from '../../database/schema';
import { GuestHistoryService } from './guest-history.service';
import { guestTokenHash } from './guest-sessions.service';

const POLL_INTERVAL_MS = 2_000;
const MAX_ATTEMPTS = 5;
const GUEST_SESSION_CLAIMED = 'auth.guest_session_claimed';
const GUEST_HISTORY_TRANSFERRED = 'auth.guest_history_transferred';

export interface BookingResume {
  intent: BookingIntent;
  status: 'AVAILABILITY_CHECK_REQUIRED' | 'SLOT_UNAVAILABLE';
}

@Injectable()
export class GuestPromotionService {
  private readonly logger = new Logger(GuestPromotionService.name);
  private timer?: NodeJS.Timeout;
  private running?: Promise<void>;

  constructor(
    @InjectDb() private readonly db: Database,
    private readonly history: GuestHistoryService,
    private readonly events: EventBus,
  ) {}

  /**
   * Call after successful login or email verification, inside the auth transaction.
   * A savepoint keeps a failed claim from undoing successful authentication.
   */
  async claim(
    tx: Transaction,
    userId: string,
    guestToken?: string,
  ): Promise<BookingResume | undefined> {
    const tokenHash = guestTokenHash(guestToken);
    if (!tokenHash) return;

    try {
      return await tx.transaction(async (savepoint) => {
        const [session] = await savepoint
          .select()
          .from(guestSessions)
          .where(
            and(
              eq(guestSessions.tokenHash, tokenHash),
              sql`${guestSessions.expiresAt} > now()`,
            ),
          )
          .for('update');

        if (!session) return;

        if (session.claimedAt) {
          const [owned] = await savepoint
            .select({ id: guestPromotionOutbox.id })
            .from(guestPromotionOutbox)
            .where(
              and(
                eq(guestPromotionOutbox.guestId, session.id),
                eq(guestPromotionOutbox.userId, userId),
              ),
            );

          return owned ? bookingResume(session.bookingIntent) : undefined;
        }

        await savepoint
          .update(guestSessions)
          .set({ claimedAt: sql`now()` })
          .where(eq(guestSessions.id, session.id));

        const event = createEvent(GUEST_SESSION_CLAIMED, {
          guestId: session.id,
          userId,
        });

        await savepoint.insert(guestPromotionOutbox).values({
          id: event.eventId,
          ...event.payload,
          correlationId: event.correlationId,
        });

        return bookingResume(session.bookingIntent);
      });
    } catch (error: unknown) {
      const details =
        error instanceof Error
          ? error.stack ?? error.message
          : String(error);

      this.logger.error(
        `Guest session claim could not be recorded: ${details}`,
      );

      return undefined;
    }
  }

  claimForPatient(userId: string, guestToken?: string) {
    return this.db.transaction((tx) => this.claim(tx, userId, guestToken));
  }

  onModuleInit(): void {
    this.timer = setInterval(() => {
      if (this.running) return;

      this.running = this.processNext()
        .then(() => undefined)
        .catch((error: unknown) => {
          const details =
            error instanceof Error
              ? error.stack ?? error.message
              : String(error);

          this.logger.error(
            `Guest promotion worker could not read its queue: ${details}`,
          );
        })
        .finally(() => {
          this.running = undefined;
        });
    }, POLL_INTERVAL_MS);

    this.timer.unref();
  }

  async onModuleDestroy(): Promise<void> {
    if (this.timer) {
      clearInterval(this.timer);
    }

    await this.running;
  }

  async processNext(): Promise<boolean> {
    const outcome = await this.db.transaction(async (tx) => {
      const [job] = await tx
        .select()
        .from(guestPromotionOutbox)
        .where(
          and(
            isNull(guestPromotionOutbox.processedAt),
            isNull(guestPromotionOutbox.failedAt),
            sql`${guestPromotionOutbox.availableAt} <= now()`,
          ),
        )
        .orderBy(
          asc(guestPromotionOutbox.availableAt),
          asc(guestPromotionOutbox.createdAt),
        )
        .limit(1)
        .for('update', { skipLocked: true });

      if (!job) return;

      const selection = eq(guestPromotionOutbox.id, job.id);

      try {
        await tx.transaction(async (savepoint) => {
          await this.history.transfer(
            savepoint,
            job.guestId,
            job.userId,
          );

          await savepoint
            .update(guestPromotionOutbox)
            .set({ processedAt: sql`now()` })
            .where(selection);
        });

        return { job, transferred: true };
      } catch {
        const attempts = job.attempts + 1;
        const deadLettered = attempts >= MAX_ATTEMPTS;

        await tx
          .update(guestPromotionOutbox)
          .set({
            attempts,
            availableAt: sql`now() + make_interval(secs => ${2 ** attempts})`,
            failedAt: deadLettered ? sql`now()` : null,
          })
          .where(selection);

        return {
          job,
          transferred: false,
          attempts,
          deadLettered,
        };
      }
    });

    if (!outcome) return false;

    const { job } = outcome;

    if (outcome.transferred) {
      runWithCorrelationId(job.correlationId, () =>
        this.events.publish(
          createEvent(GUEST_HISTORY_TRANSFERRED, {
            userId: job.userId,
            guestId: job.guestId,
          }),
        ),
      );
    } else {
      this.logger.warn(
        `${GUEST_SESSION_CLAIMED} attempt ${outcome.attempts} failed (eventId=${job.id}, correlationId=${job.correlationId}, deadLettered=${outcome.deadLettered})`,
      );
    }

    return true;
  }
}

function bookingResume(
  intent: BookingIntent | null,
): BookingResume | undefined {
  if (!intent) return;

  const status =
    Date.parse(intent.startsAt) <= Date.now()
      ? 'SLOT_UNAVAILABLE'
      : 'AVAILABILITY_CHECK_REQUIRED';

  return { intent, status };
}
