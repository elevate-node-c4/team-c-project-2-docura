import { and, eq, gt, lte, or, sql } from 'drizzle-orm';
import { appointments } from '../../database/schema';

const isConfirmed = eq(appointments.status, 'confirmed');

/**
 * An appointment is upcoming until its time comes, and then it is completed.
 *
 * AppointmentLifecycleService saves "completed" once a minute. These conditions also
 * look at the clock, so the patient never sees a visit in the wrong tab until then.
 */
export const isUpcoming = and(
  isConfirmed,
  gt(appointments.startsAt, sql`now()`),
);

export const isCompleted = or(
  eq(appointments.status, 'completed'),
  and(isConfirmed, lte(appointments.startsAt, sql`now()`)),
);
