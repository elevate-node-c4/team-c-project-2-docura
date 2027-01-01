import { Injectable, type OnModuleInit } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import { type DomainEvent, EventBus } from '../../common/events/event-bus';
import { type Database, InjectDb } from '../../database/database.module';
import { doctorQuestions, notifications } from '../../database/schema';
import {
  type QuestionAnsweredEvent,
  QuestionEventNames,
  type QuestionOverdueEvent,
} from '../assistant/ask-doctor/ask-doctor.events';
import {
  type AppointmentBookedEvent,
  BookingEventNames,
  type ReminderDueEvent,
} from '../booking/booking.events';
import {
  AppointmentsService,
  doctorTitle,
} from '../booking/appointments.service';
import { formatEgp } from '../payment/money';
import {
  PaymentEventNames,
  type PaymentRefundedEvent,
} from '../payment/payment.events';
import {
  PRESCRIPTION_ISSUED,
  type PrescriptionIssuedEvent,
} from '../prescription/prescription.events';
import { bookedNotification, reminderNotification } from './notification-texts';
import { isStillDue } from './reminder-check';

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
    this.events.subscribe<QuestionAnsweredEvent>(
      QuestionEventNames.answered,
      name,
      (event) => this.onQuestionAnswered(event),
    );
    this.events.subscribe<QuestionOverdueEvent>(
      QuestionEventNames.overdue,
      name,
      (event) => this.onQuestionOverdue(event),
    );
  }

  private async onBooked(event: AppointmentBookedEvent): Promise<void> {
    const { userId, appointmentId } = event.payload;
    const visit = await this.appointments.details(appointmentId);
    await this.save(event, {
      userId,
      ...bookedNotification({
        appointmentId,
        doctorName: visit.doctor.name,
        clinicName: visit.clinic.name,
        // From the event: the visit may have moved before this was delivered.
        startsAt: new Date(event.payload.startsAt),
      }),
    });
  }

  private async onReminderDue(event: ReminderDueEvent): Promise<void> {
    const { userId, appointmentId } = event.payload;
    const visit = await this.appointments.details(appointmentId);
    if (!isStillDue(event, visit)) return;
    await this.save(event, {
      userId,
      ...reminderNotification(
        {
          appointmentId,
          doctorName: visit.doctor.name,
          clinicName: visit.clinic.name,
          startsAt: visit.startsAt,
        },
        new Date(event.occurredAt),
      ),
    });
  }

  private async onRefunded(event: PaymentRefundedEvent): Promise<void> {
    const { userId, amountPiastres } = event.payload;
    await this.save(event, {
      userId,
      title: 'Payment returned',
      body: `The time you chose was no longer available, so we are returning EGP ${formatEgp(amountPiastres)} to your card.`,
      params: { amountPiastres },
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
      params: { doctorName: visit.doctor.name },
    });
  }

  // Nothing medical in these two: notifications are not encrypted.
  private async onQuestionAnswered(
    event: QuestionAnsweredEvent,
  ): Promise<void> {
    const { userId, questionId } = event.payload;
    if (!(await this.questionStatus(questionId))) return; // deleted a moment ago
    await this.save(event, {
      userId,
      questionId,
      title: 'Your question was answered',
      body: 'A doctor answered your question. Open it to read the answer.',
    });
  }

  private async onQuestionOverdue(event: QuestionOverdueEvent): Promise<void> {
    const { userId, questionId } = event.payload;
    if ((await this.questionStatus(questionId)) !== 'pending') return;
    await this.save(event, {
      userId,
      questionId,
      title: 'Your question is still waiting',
      body: 'Sorry, no doctor has answered your question yet. You can book an appointment with a doctor instead.',
    });
  }

  private async questionStatus(questionId: string) {
    const [question] = await this.db
      .select({ status: doctorQuestions.status })
      .from(doctorQuestions)
      .where(eq(doctorQuestions.id, questionId));
    return question?.status;
  }

  private async save(
    event: DomainEvent,
    notification: {
      userId: string;
      appointmentId?: string;
      questionId?: string;
      title: string;
      body: string;
      params?: Record<string, unknown>;
    },
  ): Promise<void> {
    await this.db
      .insert(notifications)
      .values({ ...notification, type: event.name, eventId: event.eventId })
      .onConflictDoNothing(); // the same event twice: one notification
  }
}
