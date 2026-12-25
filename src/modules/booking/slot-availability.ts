import { and, eq, gt, isNull, lt, ne, or, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import type { DbOrTx } from '../../database/database.module';
import { appointments, slotHolds, slots } from '../../database/schema';

export const BOOKING_WINDOW_DAYS = 30;

/** `exceptAppointmentId` lets a reschedule ignore the appointment it is moving. */
export function bookedSlots(db: DbOrTx, exceptAppointmentId?: string) {
  const bookedSlot = alias(slots, 'booked_slot');
  return db
    .select({ id: appointments.id })
    .from(appointments)
    .leftJoin(
      bookedSlot,
      and(
        eq(bookedSlot.doctorId, appointments.doctorId),
        eq(bookedSlot.clinicId, appointments.clinicId),
        eq(bookedSlot.startsAt, appointments.startsAt),
      ),
    )
    .where(
      and(
        eq(appointments.doctorId, slots.doctorId),
        ne(appointments.status, 'cancelled'),
        exceptAppointmentId
          ? ne(appointments.id, exceptAppointmentId)
          : undefined,
        or(
          eq(appointments.startsAt, slots.startsAt),
          and(
            lt(appointments.startsAt, slots.endsAt),
            gt(bookedSlot.endsAt, slots.startsAt),
          ),
        ),
      ),
    );
}

export function activeHolds(db: DbOrTx, now = sql`statement_timestamp()`) {
  const heldSlot = alias(slots, 'held_slot');
  return db
    .select({ id: slotHolds.id })
    .from(slotHolds)
    .innerJoin(heldSlot, eq(heldSlot.id, slotHolds.slotId))
    .where(
      and(
        eq(heldSlot.doctorId, slots.doctorId),
        lt(heldSlot.startsAt, slots.endsAt),
        gt(heldSlot.endsAt, slots.startsAt),
        isNull(slotHolds.closedAt),
        gt(slotHolds.expiresAt, now),
      ),
    );
}
