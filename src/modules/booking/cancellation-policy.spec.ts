import {
  canRescheduleAt,
  cancellationOutcome,
  FREE_WINDOW_HOURS,
} from './cancellation-policy';

const HOUR = 60 * 60 * 1000;
const now = new Date('2026-12-20T10:00:00.000Z');
const startsIn = (ms: number) => new Date(now.getTime() + ms);

describe('24-hour cancellation policy (BR-20, BR-21, D1)', () => {
  it('is 24 hours', () => expect(FREE_WINDOW_HOURS).toBe(24));

  it('30 hours away is a free cancellation', () => {
    expect(cancellationOutcome(startsIn(30 * HOUR), now)).toBe(
      'FREE_CANCELLATION',
    );
  });

  it('EXACTLY 24h00m00s away is still free (the boundary counts as free)', () => {
    expect(cancellationOutcome(startsIn(24 * HOUR), now)).toBe(
      'FREE_CANCELLATION',
    );
  });

  it('one millisecond inside the window is no refund', () => {
    expect(cancellationOutcome(startsIn(24 * HOUR - 1), now)).toBe('NO_REFUND');
  });

  it('6 hours away is no refund', () => {
    expect(cancellationOutcome(startsIn(6 * HOUR), now)).toBe('NO_REFUND');
  });

  it('opened at 24h05m but confirmed at 23h58m: the confirm-time clock decides', () => {
    const appointment = startsIn(24 * HOUR + 5 * 60_000);
    const atPreview = now;
    const atConfirm = new Date(now.getTime() + 7 * 60_000);
    expect(cancellationOutcome(appointment, atPreview)).toBe(
      'FREE_CANCELLATION',
    );
    expect(cancellationOutcome(appointment, atConfirm)).toBe('NO_REFUND');
  });

  it('rescheduling follows the same boundary (BR-25)', () => {
    expect(canRescheduleAt(startsIn(24 * HOUR), now)).toBe(true);
    expect(canRescheduleAt(startsIn(24 * HOUR - 1), now)).toBe(false);
    expect(canRescheduleAt(startsIn(2 * HOUR), now)).toBe(false);
  });
});
