import { doctorTitle } from '../booking/appointments.service';
import { CAIRO, cairoDay, offsetDay } from '../booking/cairo-time';
import { REFUND_BUSINESS_DAYS } from '../booking/cancellation-policy';
import { formatEgp } from '../payment/money';

/**
 * What one notification says. `type` and `params` are what the app translates (BR-46);
 * `title` and `body` are the English fallback shown in the design.
 */
export interface NotificationDraft {
  type: string;
  title: string;
  body: string;
  params: Record<string, unknown>;
  appointmentId?: string;
}

const dateText = new Intl.DateTimeFormat('en-GB', {
  timeZone: CAIRO,
  day: 'numeric',
  month: 'long',
  year: 'numeric',
});
const clockText = new Intl.DateTimeFormat('en-US', {
  timeZone: CAIRO,
  hour: 'numeric',
  minute: '2-digit',
});
// Intl puts a special narrow space before AM and PM. Make it a normal one.
const clock = (time: Date) => clockText.format(time).replace(/\s/g, ' ');

/** "15 October 2025 - 3:00 PM", as on the Notifications screen. Always Cairo time. */
export function inboxDateAndTime(time: Date): string {
  return `${dateText.format(time)} - ${clock(time)}`;
}

/** "tomorrow at 5:00 PM", counted in Cairo days. Further away, the full date. */
export function relativeDayAndTime(time: Date, now: Date): string {
  const today = cairoDay(now);
  const day = cairoDay(time);
  if (day === today) return `today at ${clock(time)}`;
  if (day === offsetDay(today, 1)) return `tomorrow at ${clock(time)}`;
  return `on ${inboxDateAndTime(time)}`;
}

interface Visit {
  appointmentId: string;
  doctorName: string;
  clinicName: string;
  startsAt: Date;
}

const visitParams = (visit: Visit) => ({
  doctorName: visit.doctorName,
  clinicName: visit.clinicName,
  startsAt: visit.startsAt.toISOString(),
});

export function bookedNotification(visit: Visit): NotificationDraft {
  return {
    type: 'appointment.booked',
    title: 'Booking Confirmed',
    body: `Your appointment with ${doctorTitle(visit.doctorName)} at ${visit.clinicName} on ${inboxDateAndTime(visit.startsAt)} has been confirmed. Please arrive 15 minutes before.`,
    params: visitParams(visit),
    appointmentId: visit.appointmentId,
  };
}

/** `now` is when the reminder is sent: "tomorrow" is counted from it. */
export function reminderNotification(
  visit: Visit,
  now: Date,
): NotificationDraft {
  return {
    type: 'appointment.reminder_due',
    title: 'Appointment Reminder',
    body: `Reminder: You have an appointment with ${doctorTitle(visit.doctorName)} ${relativeDayAndTime(visit.startsAt, now)}. Please arrive 15 minutes before.`,
    params: visitParams(visit),
    appointmentId: visit.appointmentId,
  };
}

/** "Dr. Omar Ahmed has been added to favorite" (CAT-5). */
export function favoritedNotification(doctorName: string): NotificationDraft {
  return {
    type: 'doctor.favorited',
    title: 'Added to favorites',
    body: `${doctorTitle(doctorName)} has been added to favorite`,
    params: { doctorName },
  };
}

export function cancelledNotification(input: {
  appointmentId: string;
  doctorName: string;
  startsAt: Date;
  outcome: 'FREE_CANCELLATION' | 'NO_REFUND';
  refundAmountPiastres: number | null;
}): NotificationDraft {
  const { min, max } = REFUND_BUSINESS_DAYS;
  const refund =
    input.outcome === 'NO_REFUND'
      ? 'No refund was issued because it was cancelled less than 24 hours before the visit.'
      : input.refundAmountPiastres
        ? `Your refund of EGP ${formatEgp(input.refundAmountPiastres)} is on its way and takes ${min} to ${max} business days.`
        : 'No fees were charged.';
  return {
    type: 'appointment.cancelled',
    title: 'Appointment cancelled',
    body: `Your appointment with ${doctorTitle(input.doctorName)} on ${inboxDateAndTime(input.startsAt)} has been cancelled. ${refund}`,
    params: {
      doctorName: input.doctorName,
      startsAt: input.startsAt.toISOString(),
      outcome: input.outcome,
      refundAmountPiastres: input.refundAmountPiastres,
    },
    appointmentId: input.appointmentId,
  };
}

export function rescheduledNotification(visit: Visit): NotificationDraft {
  return {
    type: 'appointment.rescheduled',
    title: 'Appointment rescheduled',
    body: `Your appointment with ${doctorTitle(visit.doctorName)} at ${visit.clinicName} has moved to ${inboxDateAndTime(visit.startsAt)}. Please arrive 15 minutes before.`,
    params: visitParams(visit),
    appointmentId: visit.appointmentId,
  };
}
