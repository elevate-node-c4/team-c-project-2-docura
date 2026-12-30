import type { DomainEvent } from '../../common/events/event-bus';

export const BookingEventNames = {
  appointmentBooked: 'appointment.booked',
  rescheduled: 'appointment.rescheduled',
  reminderDue: 'appointment.reminder_due',
  completed: 'appointment.completed',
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

/** Published by AppointmentChangesService (BOOK-7). `startsAt` is the new time. */
export type AppointmentRescheduledEvent = DomainEvent<
  typeof BookingEventNames.rescheduled,
  { appointmentId: string; userId: string; startsAt: string }
>;

/** The visit's time has come (BOOK-5). */
export type AppointmentCompletedEvent = DomainEvent<
  typeof BookingEventNames.completed,
  { appointmentId: string; userId: string; doctorId: string; clinicId: string }
>;

export type ReminderDueEvent = DomainEvent<
  typeof BookingEventNames.reminderDue,
  { appointmentId: string; userId: string; startsAt: string }
>;
