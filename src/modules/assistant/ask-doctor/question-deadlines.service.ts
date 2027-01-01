import {
  Injectable,
  Logger,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { createEvent } from '../../../common/events/event-bus';
import { OutboxService } from '../../../common/events/outbox';
import { type Database, InjectDb } from '../../../database/database.module';
import { doctorQuestions } from '../../../database/schema';
import {
  QuestionEventNames,
  type QuestionEscalatedEvent,
  type QuestionOverdueEvent,
} from './ask-doctor.events';
import { olderThan } from './question-deadlines';

const CHECK_EVERY_MS = 60_000;

/**
 * Looks every minute for questions that waited too long (ENG-2).
 *
 * Several copies of the app can run this at the same time. An UPDATE locks its rows, so
 * the second copy waits, sees that the time is already filled in, and does nothing.
 */
@Injectable()
export class QuestionDeadlinesService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(QuestionDeadlinesService.name);
  private timer?: NodeJS.Timeout;

  constructor(
    @InjectDb() private readonly db: Database,
    private readonly outbox: OutboxService,
  ) {}

  onModuleInit() {
    this.timer = setInterval(() => {
      this.check().catch(() =>
        this.logger.warn('Could not check the waiting questions'),
      );
    }, CHECK_EVERY_MS);
    this.timer.unref();
  }

  onModuleDestroy() {
    clearInterval(this.timer);
  }

  async check(): Promise<void> {
    await this.escalate();
    await this.tellPatients();
    await this.deleteOld();
  }

  /** 20 hours without an answer: the clinic's team still has 4 hours. */
  private async escalate(): Promise<void> {
    await this.db.transaction(async (tx) => {
      const late = await tx
        .update(doctorQuestions)
        .set({ escalatedAt: sql`now()` })
        .where(
          and(
            eq(doctorQuestions.status, 'pending'),
            isNull(doctorQuestions.escalatedAt),
            olderThan('20 hours'),
          ),
        )
        .returning({ questionId: doctorQuestions.id });
      for (const { questionId } of late) {
        const event: QuestionEscalatedEvent = createEvent(
          QuestionEventNames.escalated,
          { questionId },
        );
        await this.outbox.add(tx, event);
        this.logger.warn(`Question ${questionId} has no answer after 20 hours`);
      }
    });
  }

  /** 24 hours without an answer: the patient gets a notification. */
  private async tellPatients(): Promise<void> {
    await this.db.transaction(async (tx) => {
      const late = await tx
        .update(doctorQuestions)
        .set({ overdueAt: sql`now()` })
        .where(
          and(
            eq(doctorQuestions.status, 'pending'),
            isNull(doctorQuestions.overdueAt),
            olderThan('24 hours'),
          ),
        )
        .returning({
          questionId: doctorQuestions.id,
          userId: doctorQuestions.userId,
        });
      for (const ids of late) {
        const event: QuestionOverdueEvent = createEvent(
          QuestionEventNames.overdue,
          ids,
        );
        await this.outbox.add(tx, event);
      }
    });
  }

  private async deleteOld(): Promise<void> {
    await this.db.delete(doctorQuestions).where(olderThan('12 months'));
  }
}
