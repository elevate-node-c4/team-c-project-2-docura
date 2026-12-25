import {
  Injectable,
  Logger,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import { and, asc, eq, isNull, lte, sql } from 'drizzle-orm';
import { createEvent, EventBus } from '../../common/events/event-bus';
import { OutboxService } from '../../common/events/outbox';
import { type Database, InjectDb } from '../../database/database.module';
import { appointmentReminders, appointments } from '../../database/schema';
import {
  type AppointmentBookedEvent,
  type AppointmentRescheduledEvent,
  BookingEventNames,
  type ReminderDueEvent,
} from './booking.events';

const CHECK_EVERY_MS = 60_000;
const HOUR_MS = 60 * 60 * 1000;

/**
 * When to remind the patient: 24 hours before, or 2 hours before when the appointment
 * is booked later than that. Booked even later, there is nothing left to remind.
 */
export function reminderTime(startsAt: Date, now: Date): Date | null {
  for (const hours of [24, 2]) {
    const time = new Date(startsAt.getTime() - hours * HOUR_MS);
    if (time > now) return time;
  }
  return null;
}

@Injectable()
export class RemindersService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(RemindersService.name);
  private timer?: NodeJS.Timeout;

  constructor(
    @InjectDb() private readonly db: Database,
    private readonly events: EventBus,
    private readonly outbox: OutboxService,
  ) {}

  onModuleInit() {
    this.events.subscribe<AppointmentBookedEvent>(
      BookingEventNames.appointmentBooked,
      RemindersService.name,
      (event) => this.schedule(event),
    );
    this.events.subscribe<AppointmentRescheduledEvent>(
      BookingEventNames.rescheduled,
      RemindersService.name,
      (event) => this.move(event),
    );
    this.timer = setInterval(() => {
      this.sendDue().catch(() =>
        this.logger.warn('Could not check the appointment reminders'),
      );
    }, CHECK_EVERY_MS);
    this.timer.unref();
  }

  onModuleDestroy() {
    clearInterval(this.timer);
  }

  private async schedule({ payload }: AppointmentBookedEvent): Promise<void> {
    const remindAt = reminderTime(new Date(payload.startsAt), new Date());
    if (!remindAt) return;
    await this.db
      .insert(appointmentReminders)
      .values({ appointmentId: payload.appointmentId, remindAt })
      .onConflictDoNothing(); // the same event twice: one reminder
  }

  /** The appointment has a new time, so the reminder gets one too (BOOK-7). */
  private async move({ payload }: AppointmentRescheduledEvent): Promise<void> {
    const { appointmentId } = payload;
    const remindAt = reminderTime(new Date(payload.startsAt), new Date());
    if (!remindAt) {
      await this.db
        .delete(appointmentReminders)
        .where(eq(appointmentReminders.appointmentId, appointmentId));
      return;
    }
    await this.db
      .insert(appointmentReminders)
      .values({ appointmentId, remindAt })
      .onConflictDoUpdate({
        target: appointmentReminders.appointmentId,
        set: { remindAt, handledAt: null },
      });
  }

  /** Publishes appointment.reminder_due for the reminders whose time has come. */
  async sendDue(): Promise<void> {
    await this.db.transaction(async (tx) => {
      const due = await tx
        .select({
          appointmentId: appointments.id,
          userId: appointments.userId,
          startsAt: appointments.startsAt,
          status: appointments.status,
        })
        .from(appointmentReminders)
        .innerJoin(
          appointments,
          eq(appointments.id, appointmentReminders.appointmentId),
        )
        .where(
          and(
            isNull(appointmentReminders.handledAt),
            lte(appointmentReminders.remindAt, sql`now()`),
          ),
        )
        .orderBy(asc(appointmentReminders.remindAt))
        .limit(50)
        .for('update', { of: appointmentReminders, skipLocked: true });

      for (const { status, startsAt, ...appointment } of due) {
        // Cancelled in the meantime, or the app was off until the visit started.
        if (status === 'confirmed' && startsAt > new Date()) {
          const event: ReminderDueEvent = createEvent(
            BookingEventNames.reminderDue,
            { ...appointment, startsAt: startsAt.toISOString() },
          );
          await this.outbox.add(tx, event);
        }
        await tx
          .update(appointmentReminders)
          .set({ handledAt: sql`now()` })
          .where(
            eq(appointmentReminders.appointmentId, appointment.appointmentId),
          );
      }
    });
  }
}
