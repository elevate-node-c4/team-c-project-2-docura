import type { DomainEvent } from '../../common/events/event-bus';

export const BookingEventNames = {
  appointmentBooked: 'appointment.booked',
  reminderDue: 'appointment.reminder_due',
} as const;

/** Ids only: a consumer that needs a name or an email address reads it itself. */
export type AppointmentBookedEvent = DomainEvent<
  typeof BookingEventNames.appointmentBooked,
  {
    appointmentId: string;
    userId: string;
    doctorId: string;
    clinicId: string;
    startsAt: string;
    paymentId: string;
  }
>;

export type ReminderDueEvent = DomainEvent<
  typeof BookingEventNames.reminderDue,
  { appointmentId: string; userId: string; startsAt: string }
>;
