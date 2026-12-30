import {
  HttpStatus,
  Injectable,
  Logger,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import { and, eq, inArray, lte, sql } from 'drizzle-orm';
import { AppException } from '../../common/errors/app.exception';
import { createEvent } from '../../common/events/event-bus';
import { OutboxService } from '../../common/events/outbox';
import { type Database, InjectDb } from '../../database/database.module';
import { appointments, prescriptions } from '../../database/schema';
import { appointmentNotFound } from './appointment-changes.errors';
import { isCompleted } from './appointment-status';
import {
  type AppointmentCompletedEvent,
  BookingEventNames,
} from './booking.events';

const CHECK_EVERY_MS = 60_000;
const BATCH_SIZE = 100;

/**
 * What happens to an appointment when its time comes (BOOK-5):
 *
 *   confirmed ──► completed        by the clock
 *   completed ──► no_show          when an admin says that the patient did not come
 */
@Injectable()
export class AppointmentLifecycleService
  implements OnModuleInit, OnModuleDestroy
{
  private readonly logger = new Logger(AppointmentLifecycleService.name);
  private timer?: NodeJS.Timeout;

  constructor(
    @InjectDb() private readonly db: Database,
    private readonly outbox: OutboxService,
  ) {}

  onModuleInit() {
    this.timer = setInterval(() => {
      this.completePast().catch(() =>
        this.logger.warn('Could not complete the past appointments'),
      );
    }, CHECK_EVERY_MS);
    this.timer.unref();
  }

  onModuleDestroy() {
    clearInterval(this.timer);
  }

  /** SKIP LOCKED: several copies of the app never complete the same appointment twice. */
  async completePast(): Promise<void> {
    await this.db.transaction(async (tx) => {
      const past = tx
        .select({ id: appointments.id })
        .from(appointments)
        .where(
          and(
            eq(appointments.status, 'confirmed'),
            lte(appointments.startsAt, sql`now()`),
          ),
        )
        .orderBy(appointments.startsAt)
        .limit(BATCH_SIZE)
        .for('update', { skipLocked: true });
      const completed = await tx
        .update(appointments)
        .set({ status: 'completed' })
        .where(inArray(appointments.id, past))
        .returning();

      for (const { id, userId, doctorId, clinicId } of completed) {
        const event: AppointmentCompletedEvent = createEvent(
          BookingEventNames.completed,
          { appointmentId: id, userId, doctorId, clinicId },
        );
        await this.outbox.add(tx, event);
      }
    });
  }

  /** Final: a no-show never becomes completed, cancelled or refunded. Safe to repeat. */
  async recordNoShow(appointmentId: string): Promise<void> {
    await this.db.transaction(async (tx) => {
      const [appointment] = await tx
        .select({
          status: appointments.status,
          completed: sql<boolean>`${isCompleted}`,
        })
        .from(appointments)
        .where(eq(appointments.id, appointmentId))
        .for('update');
      if (!appointment) throw appointmentNotFound();
      if (appointment.status === 'no_show') return;

      const [prescription] = await tx
        .select({ id: prescriptions.id })
        .from(prescriptions)
        .where(eq(prescriptions.appointmentId, appointmentId));
      if (!appointment.completed || prescription) throw noShowNotAllowed();

      await tx
        .update(appointments)
        .set({ status: 'no_show' })
        .where(eq(appointments.id, appointmentId));
    });
    this.logger.log(`Admin: appointment ${appointmentId} is a no-show`);
  }
}

const noShowNotAllowed = () =>
  new AppException(
    HttpStatus.CONFLICT,
    'NO_SHOW_NOT_ALLOWED',
    'Only a past appointment without a prescription can be a no-show.',
  );
