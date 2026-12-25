import { Injectable } from '@nestjs/common';
import { and, eq, exists, gt, isNotNull, lt, sql } from 'drizzle-orm';
import { createEvent, EventBus } from '../../common/events/event-bus';
import {
  type Database,
  InjectDb,
  type Transaction,
} from '../../database/database.module';
import {
  appointments,
  clinics,
  doctorClinics,
  doctors,
  refunds,
  slots,
} from '../../database/schema';
import {
  alreadyRescheduled,
  appointmentNotChangeable,
  appointmentNotFound,
  rescheduleSameSlot,
  rescheduleSlotMismatch,
  rescheduleWindowClosed,
} from './appointment-changes.errors';
import { unavailable } from './booking.errors';
import {
  canRescheduleAt,
  cancellationOutcome,
  REFUND_BUSINESS_DAYS,
} from './cancellation-policy';
import { cairoDay, cairoMidnight, offsetDay } from './cairo-time';
import {
  activeHolds,
  bookedSlots,
  BOOKING_WINDOW_DAYS,
} from './slot-availability';

type Appointment = typeof appointments.$inferSelect;
const dbNow = sql`statement_timestamp()`;

@Injectable()
export class AppointmentChangesService {
  constructor(
    @InjectDb() private readonly db: Database,
    private readonly events: EventBus,
  ) {}

  /**
   * What would happen if the patient cancelled right now. Only a preview: the answer can
   * change before they confirm, so `cancel` decides again at the moment of confirmation.
   */
  async previewCancellation(userId: string, appointmentId: string) {
    const appointment = await this.findOwned(this.db, userId, appointmentId);
    const now = await databaseNow(this.db);
    assertChangeable(appointment, now);

    const outcome = cancellationOutcome(appointment.startsAt, now);
    const refundable = outcome === 'FREE_CANCELLATION';
    return {
      code: 'CANCELLATION_PREVIEW',
      message: refundable
        ? 'No fees will be charged!'
        : 'No refund available if you cancel now!',
      data: {
        appointmentId: appointment.id,
        startsAt: appointment.startsAt,
        outcome,
        messageCode: refundable
          ? 'CANCELLATION_FREE'
          : 'CANCELLATION_NO_REFUND',
        refundAmountPiastres: refundable ? appointment.feePiastres : 0,
        currency: 'EGP' as const,
        refundExpectedBusinessDays: refundable ? REFUND_BUSINESS_DAYS : null,
        evaluatedAt: now,
      },
    };
  }

  /**
   * Cancels for real. The refund decision is made here, from the database clock, after the
   * appointment row is locked: never from the client and never from an earlier preview.
   * Two simultaneous calls cancel once: the second finds it already cancelled.
   */
  async cancel(userId: string, appointmentId: string) {
    const done = await this.db.transaction(async (tx) => {
      const [appointment] = await tx
        .select()
        .from(appointments)
        .where(
          and(
            eq(appointments.id, appointmentId),
            eq(appointments.userId, userId),
          ),
        )
        .for('update');
      if (!appointment) throw appointmentNotFound();

      // A separate statement after the lock, so this is the moment of confirmation.
      const now = await databaseNow(tx);
      assertChangeable(appointment, now);

      const outcome = cancellationOutcome(appointment.startsAt, now);
      const refundable =
        outcome === 'FREE_CANCELLATION' && appointment.feePiastres > 0;

      // Setting the status frees the slot: availability ignores cancelled appointments.
      await tx
        .update(appointments)
        .set({ status: 'cancelled', cancelledAt: now })
        .where(eq(appointments.id, appointment.id));

      const [refund] = refundable
        ? await tx
            .insert(refunds)
            .values({
              appointmentId: appointment.id,
              amountPiastres: appointment.feePiastres,
            })
            .onConflictDoNothing()
            .returning()
        : [];
      return { appointment, outcome, refund, now };
    });

    const { appointment, outcome, refund } = done;
    this.events.publish(
      createEvent('appointment.cancelled', {
        appointmentId: appointment.id,
        userId,
        doctorId: appointment.doctorId,
        clinicId: appointment.clinicId,
        startsAt: appointment.startsAt.toISOString(),
        outcome,
        refundId: refund?.id ?? null,
      }),
    );
    if (refund) {
      this.events.publish(
        createEvent('refund.requested', {
          refundId: refund.id,
          appointmentId: appointment.id,
          userId,
          amountPiastres: refund.amountPiastres,
          currency: 'EGP',
        }),
      );
    }

    const refundable = outcome === 'FREE_CANCELLATION';
    return {
      code: 'APPOINTMENT_CANCELLED',
      message: refundable
        ? 'Cancelled Successfully! No fees will be charged.'
        : 'Appointment Cancelled! No refund available as cancellation was made less than 24 hours before the scheduled time.',
      data: {
        appointmentId: appointment.id,
        status: 'cancelled' as const,
        outcome,
        messageCode: refundable
          ? 'CANCELLATION_FREE'
          : 'CANCELLATION_NO_REFUND',
        slotReleased: true,
        refund: refund
          ? {
              id: refund.id,
              status: refund.status,
              amountPiastres: refund.amountPiastres,
              currency: 'EGP' as const,
              expectedBusinessDays: REFUND_BUSINESS_DAYS,
            }
          : null,
      },
    };
  }

  /**
   * Moves a confirmed appointment to another free slot of the same doctor and clinic.
   * Releasing the old time and taking the new one is one transaction: if anything fails
   * the original appointment is left exactly as it was (BR-25, D2).
   */
  async reschedule(userId: string, appointmentId: string, slotId: string) {
    const moved = await this.db.transaction(async (tx) => {
      const [owned] = await tx
        .select({ doctorId: appointments.doctorId })
        .from(appointments)
        .where(
          and(
            eq(appointments.id, appointmentId),
            eq(appointments.userId, userId),
          ),
        );
      if (!owned) throw appointmentNotFound();

      // Same order as checkout (doctor row first, then the appointment), so one booking
      // writer can never deadlock with another, and two patients racing for the same
      // slot are served one after the other.
      await tx
        .select({ id: doctors.id })
        .from(doctors)
        .where(eq(doctors.id, owned.doctorId))
        .for('update');
      const [appointment] = await tx
        .select()
        .from(appointments)
        .where(
          and(
            eq(appointments.id, appointmentId),
            eq(appointments.userId, userId),
          ),
        )
        .for('update');
      if (!appointment) throw appointmentNotFound();

      const now = await databaseNow(tx);
      assertChangeable(appointment, now);
      if (appointment.rescheduleCount >= 1) throw alreadyRescheduled();
      if (!canRescheduleAt(appointment.startsAt, now))
        throw rescheduleWindowClosed();

      const [target] = await tx
        .select({
          doctorId: slots.doctorId,
          clinicId: slots.clinicId,
          startsAt: slots.startsAt,
        })
        .from(slots)
        .where(eq(slots.id, slotId));
      if (!target) throw unavailable();
      if (
        target.doctorId !== appointment.doctorId ||
        target.clinicId !== appointment.clinicId
      )
        throw rescheduleSlotMismatch();
      if (target.startsAt.getTime() === appointment.startsAt.getTime())
        throw rescheduleSameSlot();

      await this.assertSlotBookable(tx, appointment, slotId);

      const [updated] = await tx
        .update(appointments)
        .set({
          startsAt: target.startsAt,
          rescheduleCount: sql`${appointments.rescheduleCount} + 1`,
          rescheduledAt: now,
        })
        .where(eq(appointments.id, appointment.id))
        .returning();
      return { before: appointment, after: updated };
    });

    const { before, after } = moved;
    this.events.publish(
      createEvent('appointment.rescheduled', {
        appointmentId: after.id,
        userId,
        doctorId: after.doctorId,
        clinicId: after.clinicId,
        previousStartsAt: before.startsAt.toISOString(),
        startsAt: after.startsAt.toISOString(),
      }),
    );
    return {
      code: 'APPOINTMENT_RESCHEDULED',
      message: 'Appointment rescheduled successfully',
      data: {
        appointmentId: after.id,
        doctorId: after.doctorId,
        clinicId: after.clinicId,
        previousStartsAt: before.startsAt,
        startsAt: after.startsAt,
        status: after.status,
        rescheduleCount: after.rescheduleCount,
        // The patient already paid: nothing more is charged or refunded.
        additionalChargePiastres: 0,
      },
    };
  }

  /** The same listing rules a new booking must pass, ignoring the appointment being moved. */
  private async assertSlotBookable(
    tx: Transaction,
    appointment: Appointment,
    slotId: string,
  ) {
    const endOfWindow = cairoMidnight(
      offsetDay(cairoDay(new Date()), BOOKING_WINDOW_DAYS),
    );
    const [listing] = await tx
      .select({
        booked: sql<boolean>`${exists(bookedSlots(tx, appointment.id))}`,
        held: sql<boolean>`${exists(activeHolds(tx))}`,
      })
      .from(slots)
      .innerJoin(doctors, eq(doctors.id, slots.doctorId))
      .innerJoin(
        doctorClinics,
        and(
          eq(doctorClinics.doctorId, slots.doctorId),
          eq(doctorClinics.clinicId, slots.clinicId),
        ),
      )
      .innerJoin(clinics, eq(clinics.id, slots.clinicId))
      .where(
        and(
          eq(slots.id, slotId),
          eq(doctors.active, true),
          isNotNull(doctors.verifiedAt),
          eq(doctorClinics.active, true),
          eq(clinics.active, true),
          gt(slots.startsAt, dbNow),
          lt(slots.startsAt, endOfWindow),
        ),
      )
      .for('share', { of: [doctorClinics, clinics] });
    if (!listing || listing.booked || listing.held) throw unavailable();
  }

  private async findOwned(
    db: Database | Transaction,
    userId: string,
    appointmentId: string,
  ): Promise<Appointment> {
    const [appointment] = await db
      .select()
      .from(appointments)
      .where(
        and(
          eq(appointments.id, appointmentId),
          eq(appointments.userId, userId),
        ),
      );
    if (!appointment) throw appointmentNotFound();
    return appointment;
  }
}

/** Only a confirmed appointment that has not started can be cancelled or rescheduled. */
function assertChangeable(appointment: Appointment, now: Date): void {
  switch (appointment.status) {
    case 'cancelled':
      throw appointmentNotChangeable('ALREADY_CANCELLED');
    case 'completed':
      throw appointmentNotChangeable('COMPLETED');
    case 'no_show':
      throw appointmentNotChangeable('NO_SHOW');
    case 'confirmed':
      break;
    default:
      throw appointmentNotChangeable('NOT_CONFIRMED');
  }
  if (appointment.startsAt.getTime() <= now.getTime())
    throw appointmentNotChangeable('ALREADY_STARTED');
}

async function databaseNow(db: Database | Transaction): Promise<Date> {
  const { rows } = await db.execute<{ now: Date | string }>(
    sql`select statement_timestamp() as now`,
  );
  return new Date(rows[0].now);
}
