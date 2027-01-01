import { Injectable, type OnModuleInit } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import { type DomainEvent, EventBus } from '../../common/events/event-bus';
import { type Database, InjectDb } from '../../database/database.module';
import { notifications, refunds } from '../../database/schema';
import { AppointmentsService } from '../booking/appointments.service';
import {
  type AppointmentRescheduledEvent,
  BookingEventNames,
} from '../booking/booking.events';
import {
  type DoctorFavoritedEvent,
  FavoriteEventNames,
} from '../catalog/favorites/favorites.events';
import {
  APPOINTMENT_CANCELLED,
  type AppointmentCancelledEvent,
} from './notification.events';
import {
  cancelledNotification,
  favoritedNotification,
  type NotificationDraft,
  rescheduledNotification,
} from './notification-texts';

/**
 * Turns favorites, cancellations and reschedules into inbox entries (ENG-1). It only
 * listens to events: if it fails, the favorite, the cancellation, etc. still happened.
 *
 * Bookings, reminders, returned payments, prescriptions and questions belong to
 * NotificationsConsumer. Never listen to the same event in both: they would race to
 * write the one notification that event may have.
 */
@Injectable()
export class EngagementNotificationsConsumer implements OnModuleInit {
  constructor(
    private readonly events: EventBus,
    @InjectDb() private readonly db: Database,
    private readonly appointments: AppointmentsService,
  ) {}

  onModuleInit(): void {
    const name = EngagementNotificationsConsumer.name;
    this.events.subscribe<DoctorFavoritedEvent>(
      FavoriteEventNames.doctorFavorited,
      name,
      (event) => this.onFavorited(event),
    );
    this.events.subscribe<AppointmentCancelledEvent>(
      APPOINTMENT_CANCELLED,
      name,
      (event) => this.onCancelled(event),
    );
    this.events.subscribe<AppointmentRescheduledEvent>(
      BookingEventNames.rescheduled,
      name,
      (event) => this.onRescheduled(event),
    );
  }

  private onFavorited(event: DoctorFavoritedEvent) {
    return this.save(
      event,
      event.payload.userId,
      favoritedNotification(event.payload.doctorName),
    );
  }

  private async onCancelled(event: AppointmentCancelledEvent) {
    const { appointmentId, userId, outcome, refundId, startsAt } =
      event.payload;
    const visit = await this.appointments.details(appointmentId);
    const refundAmountPiastres = refundId
      ? await this.refundAmount(refundId)
      : null;
    await this.save(
      event,
      userId,
      cancelledNotification({
        appointmentId,
        doctorName: visit.doctor.name,
        startsAt: new Date(startsAt),
        outcome,
        refundAmountPiastres,
      }),
    );
  }

  private async onRescheduled(event: AppointmentRescheduledEvent) {
    const { appointmentId, userId, startsAt } = event.payload;
    const visit = await this.appointments.details(appointmentId);
    await this.save(
      event,
      userId,
      rescheduledNotification({
        appointmentId,
        doctorName: visit.doctor.name,
        clinicName: visit.clinic.name,
        startsAt: new Date(startsAt),
      }),
    );
  }

  private async refundAmount(refundId: string): Promise<number | null> {
    const [refund] = await this.db
      .select({ amount: refunds.amountPiastres })
      .from(refunds)
      .where(eq(refunds.id, refundId));
    return refund?.amount ?? null;
  }

  /** The same event twice makes one notification: `event_id` is unique. */
  private async save(
    event: DomainEvent,
    userId: string,
    draft: NotificationDraft,
  ): Promise<void> {
    await this.db
      .insert(notifications)
      .values({ userId, eventId: event.eventId, ...draft })
      .onConflictDoNothing();
  }
}
