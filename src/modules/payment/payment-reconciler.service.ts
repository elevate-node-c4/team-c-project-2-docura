import {
  Injectable,
  Logger,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import { and, asc, inArray, lt, sql } from 'drizzle-orm';
import { type Database, InjectDb } from '../../database/database.module';
import { payments } from '../../database/schema';
import { CheckoutService } from './checkout.service';

const CHECK_EVERY_MS = 60_000;
const BATCH_SIZE = 20;

/**
 * Finishes payments that were left in the middle, for example when the app stopped after
 * the card was charged but before the appointment was saved. So a patient is never
 * charged without an appointment or a refund.
 *
 * Several copies of the app can run at the same time: SKIP LOCKED and the new
 * updated_at give each payment to only one of them.
 */
@Injectable()
export class PaymentReconciler implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(PaymentReconciler.name);
  private timer?: NodeJS.Timeout;

  constructor(
    @InjectDb() private readonly db: Database,
    private readonly checkout: CheckoutService,
  ) {}

  onModuleInit() {
    this.timer = setInterval(() => {
      this.run().catch(() =>
        this.logger.warn('Could not check the unfinished payments'),
      );
    }, CHECK_EVERY_MS);
    this.timer.unref();
  }

  onModuleDestroy() {
    clearInterval(this.timer);
  }

  async run(): Promise<void> {
    for (const payment of await this.takeUnfinished()) {
      try {
        await this.checkout.reconcile(payment);
      } catch {
        this.logger.warn(`Payment ${payment.id} will be checked again`);
      }
    }
  }

  /** Payments that nobody touched for a minute. Touches them, so they wait again. */
  private takeUnfinished() {
    return this.db.transaction(async (tx) => {
      const unfinished = await tx
        .select({ id: payments.id })
        .from(payments)
        .where(
          and(
            inArray(payments.status, [
              'processing',
              'requires_action',
              'refunding',
            ]),
            lt(payments.updatedAt, sql`now() - interval '1 minute'`),
          ),
        )
        .orderBy(asc(payments.updatedAt))
        .limit(BATCH_SIZE)
        .for('update', { skipLocked: true });
      if (!unfinished.length) return [];

      return tx
        .update(payments)
        .set({ updatedAt: sql`now()` })
        .where(
          inArray(
            payments.id,
            unfinished.map(({ id }) => id),
          ),
        )
        .returning();
    });
  }
}
