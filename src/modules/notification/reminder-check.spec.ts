import { createEvent } from '../../common/events/event-bus';
import { BookingEventNames } from '../booking/booking.events';
import { isStillDue } from './reminder-check';

const startsAt = new Date('2026-12-20T12:00:00Z');
const event = createEvent(BookingEventNames.reminderDue, {
  appointmentId: 'a1',
  userId: 'u1',
  startsAt: startsAt.toISOString(),
});

describe('isStillDue', () => {
  it('is true for the same confirmed visit', () =>
    expect(isStillDue(event, { status: 'confirmed', startsAt })).toBe(true));

  it('is false when the visit was cancelled', () =>
    expect(isStillDue(event, { status: 'cancelled', startsAt })).toBe(false));

  it('is false when the visit moved to another time', () =>
    expect(
      isStillDue(event, {
        status: 'confirmed',
        startsAt: new Date('2026-12-25T12:00:00Z'),
      }),
    ).toBe(false));
});
