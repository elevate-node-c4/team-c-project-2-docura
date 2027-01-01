import { Injectable, type OnModuleInit } from '@nestjs/common';
import { EventBus } from '../../common/events/event-bus';
import { renderMailTemplate } from '../../mail/mail-templates';
import { MailService, type MailMessage } from '../../mail/mail.module';
import {
  type AppointmentDetails,
  AppointmentsService,
  doctorTitle,
} from '../booking/appointments.service';
import {
  type AppointmentBookedEvent,
  BookingEventNames,
  type ReminderDueEvent,
} from '../booking/booking.events';
import { cairoDateAndTime } from '../booking/cairo-time';
import { isStillDue } from './reminder-check';

/** 5 tries in about a minute, in case the mail server is down for a moment. */
const RETRIES = { maxAttempts: 5, baseDelayMs: 5_000 };

/** Sends the confirmation and reminder emails. */
@Injectable()
export class BookingEmailConsumer implements OnModuleInit {
  constructor(
    private readonly events: EventBus,
    private readonly mail: MailService,
    private readonly appointments: AppointmentsService,
  ) {}

  onModuleInit(): void {
    const name = BookingEmailConsumer.name;
    this.events.subscribe<AppointmentBookedEvent>(
      BookingEventNames.appointmentBooked,
      name,
      ({ payload }) => this.send(payload.appointmentId, appointmentBookedEmail),
      RETRIES,
    );
    this.events.subscribe<ReminderDueEvent>(
      BookingEventNames.reminderDue,
      name,
      (event) => this.sendReminder(event),
      RETRIES,
    );
  }

  private async sendReminder(event: ReminderDueEvent): Promise<void> {
    const visit = await this.appointments.details(event.payload.appointmentId);
    if (!isStillDue(event, visit)) return;
    await this.mail.send(await appointmentReminderEmail(visit));
  }

  private async send(
    appointmentId: string,
    write: (appointment: AppointmentDetails) => Promise<MailMessage>,
  ): Promise<void> {
    const appointment = await this.appointments.details(appointmentId);
    if (appointment.status !== 'confirmed') return; // cancelled a moment ago
    await this.mail.send(await write(appointment));
  }
}

export function appointmentBookedEmail(appointment: AppointmentDetails) {
  return appointmentEmail(appointment, {
    subject: 'Your DOCURA appointment is booked',
    title: 'Your appointment is booked',
    intro: 'Your payment went through and your appointment is confirmed.',
  });
}

export function appointmentReminderEmail(appointment: AppointmentDetails) {
  return appointmentEmail(appointment, {
    subject: 'Reminder: your DOCURA appointment',
    title: 'Your appointment is coming up',
    intro: "This is a reminder, so you don't miss your appointment.",
  });
}

async function appointmentEmail(
  appointment: AppointmentDetails,
  words: { subject: string; title: string; intro: string },
): Promise<MailMessage> {
  const values = {
    title: words.title,
    intro: words.intro,
    name: appointment.patient.name,
    doctor: doctorTitle(appointment.doctor.name),
    specialty: appointment.doctor.specialty,
    clinic: appointment.clinic.name,
    when: cairoDateAndTime(appointment.startsAt),
    year: new Date().getFullYear(),
  };
  const [html, text] = await Promise.all([
    renderMailTemplate('appointment.html', values),
    renderMailTemplate('appointment.txt', values),
  ]);
  return { to: appointment.patient.email, subject: words.subject, html, text };
}
