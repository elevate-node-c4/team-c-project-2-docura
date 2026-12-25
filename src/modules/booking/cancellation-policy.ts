/** BR-20 / BR-21 / BR-25 / D1: the 24-hour line for refunds and for rescheduling. */
export const FREE_WINDOW_HOURS = 24;
const FREE_WINDOW_MS = FREE_WINDOW_HOURS * 60 * 60 * 1000;

/** BR-26 / D6: how long a refund stays `pending` before the bank settles it. */
export const REFUND_BUSINESS_DAYS = { min: 5, max: 10 } as const;

export type CancellationOutcome = 'FREE_CANCELLATION' | 'NO_REFUND';

/**
 * True when the appointment is 24 hours or more away. The exact boundary
 * (24h 00m 00s) counts as free (D1), so this is `>=`, never `>`.
 * `now` must be the database clock, so the decision never depends on the app server's time.
 */
export function isOutsideFreeWindowBoundary(
  startsAt: Date,
  now: Date,
): boolean {
  return startsAt.getTime() - now.getTime() >= FREE_WINDOW_MS;
}

export function cancellationOutcome(
  startsAt: Date,
  now: Date,
): CancellationOutcome {
  return isOutsideFreeWindowBoundary(startsAt, now)
    ? 'FREE_CANCELLATION'
    : 'NO_REFUND';
}

/** Rescheduling follows the same 24-hour rule as cancelling (BR-25, D2). */
export const canRescheduleAt = isOutsideFreeWindowBoundary;
