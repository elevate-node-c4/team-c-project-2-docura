import { Injectable, type OnModuleInit } from '@nestjs/common';
import { type DomainEvent, EventBus } from '../../common/events/event-bus';
import { type Database, InjectDb } from '../../database/database.module';
import { notifications } from '../../database/schema';
import {
  type AppointmentBookedEvent,
  BookingEventNames,
  type ReminderDueEvent,
} from '../booking/booking.events';
import {
  AppointmentsService,
  doctorTitle,
} from '../booking/appointments.service';
import { cairoDateAndTime } from '../booking/cairo-time';
import { formatEgp } from '../payment/money';
import {
  PaymentEventNames,
  type PaymentRefundedEvent,
} from '../payment/payment.events';
import {
  PRESCRIPTION_ISSUED,
  type PrescriptionIssuedEvent,
} from '../prescription/prescription.events';

/**
 * Makes the in-app notifications. It only listens to events, so booking and payment
 * don't know about it: without this class they work exactly the same.
 */
@Injectable()
export class NotificationsConsumer implements OnModuleInit {
  constructor(
    private readonly events: EventBus,
    @InjectDb() private readonly db: Database,
    private readonly appointments: AppointmentsService,
  ) {}

  onModuleInit(): void {
    const name = NotificationsConsumer.name;
    this.events.subscribe<AppointmentBookedEvent>(
      BookingEventNames.appointmentBooked,
      name,
      (event) => this.onBooked(event),
    );
    this.events.subscribe<ReminderDueEvent>(
      BookingEventNames.reminderDue,
      name,
      (event) => this.onReminderDue(event),
    );
    this.events.subscribe<PaymentRefundedEvent>(
      PaymentEventNames.refunded,
      name,
      (event) => this.onRefunded(event),
    );
    this.events.subscribe<PrescriptionIssuedEvent>(
      PRESCRIPTION_ISSUED,
      name,
      (event) => this.onPrescriptionIssued(event),
    );
  }

  private async onBooked(event: AppointmentBookedEvent): Promise<void> {
    const { userId, appointmentId } = event.payload;
    const visit = await this.appointments.details(appointmentId);
    const when = cairoDateAndTime(visit.startsAt);
    await this.save(event, {
      userId,
      appointmentId,
      title: 'Appointment booked',
      body: `Your appointment with ${doctorTitle(visit.doctor.name)} is on ${when} at ${visit.clinic.name}. Please arrive 15 minutes before.`,
    });
  }

  private async onReminderDue(event: ReminderDueEvent): Promise<void> {
    const { userId, appointmentId } = event.payload;
    const visit = await this.appointments.details(appointmentId);
    if (visit.status !== 'confirmed') return; // cancelled a moment ago
    const when = cairoDateAndTime(visit.startsAt);
    await this.save(event, {
      userId,
      appointmentId,
      title: 'Appointment reminder',
      body: `Don't forget your appointment with ${doctorTitle(visit.doctor.name)} on ${when} at ${visit.clinic.name}. Please arrive 15 minutes before.`,
    });
  }

  private async onRefunded(event: PaymentRefundedEvent): Promise<void> {
    const { userId, amountPiastres } = event.payload;
    await this.save(event, {
      userId,
      title: 'Payment returned',
      body: `The time you chose was no longer available, so we are returning EGP ${formatEgp(amountPiastres)} to your card.`,
    });
  }

  private async onPrescriptionIssued(
    event: PrescriptionIssuedEvent,
  ): Promise<void> {
    const { userId, appointmentId } = event.payload;
    const visit = await this.appointments.details(appointmentId);
    await this.save(event, {
      userId,
      appointmentId,
      title: 'Prescription ready',
      body: `Your prescription from ${doctorTitle(visit.doctor.name)} is ready. You can download it from My Bookings.`,
    });
  }

  private async save(
    event: DomainEvent,
    notification: {
      userId: string;
      appointmentId?: string;
      title: string;
      body: string;
    },
  ): Promise<void> {
    await this.db
      .insert(notifications)
      .values({ ...notification, type: event.name, eventId: event.eventId })
      .onConflictDoNothing(); // the same event twice: one notification
  }
}
