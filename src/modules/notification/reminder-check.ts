import type { AppointmentDetails } from '../booking/appointments.service';
import type { ReminderDueEvent } from '../booking/booking.events';

/**
 * A reminder waits a moment in the outbox. If the visit was cancelled or moved in that
 * time, the reminder is for a visit that no longer exists, so it stays silent (ENG-1).
 */
export function isStillDue(
  { payload }: ReminderDueEvent,
  visit: Pick<AppointmentDetails, 'status' | 'startsAt'>,
): boolean {
  return (
    visit.status === 'confirmed' &&
    visit.startsAt.getTime() === new Date(payload.startsAt).getTime()
  );
}
