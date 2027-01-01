import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import {
  and,
  asc,
  eq,
  exists,
  gt,
  inArray,
  isNotNull,
  isNull,
  lt,
  lte,
  sql,
} from 'drizzle-orm';
import { createEvent, EventBus } from '../../common/events/event-bus';
import {
  type Database,
  InjectDb,
  type Transaction,
} from '../../database/database.module';
import {
  clinics,
  doctorClinics,
  doctors,
  slotHolds,
  slots,
} from '../../database/schema';
import {
  holdExpired,
  holdNotFound,
  priceChanged,
  unavailable,
} from './booking.errors';
import {
  activeHolds,
  bookedSlots,
  BOOKING_WINDOW_DAYS,
} from './slot-availability';
import { cairoDay, cairoMidnight, offsetDay } from './cairo-time';

const HOLD_MINUTES = 10;
const EXTENSION_MINUTES = 5;
const CHARGING_SECONDS = 30;
const dbNow = sql`statement_timestamp()`;
const runningHold = and(
  isNull(slotHolds.closedAt),
  gt(slotHolds.expiresAt, dbNow),
);

@Injectable()
export class SlotHoldsService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(SlotHoldsService.name);
  private timer?: NodeJS.Timeout;
  private sweep?: Promise<void>;

  constructor(
    @InjectDb() private readonly db: Database,
    private readonly events: EventBus,
  ) {}

  async reserve(userId: string, slotId: string, expectedFeePiastres: number) {
    const outcome = await this.db.transaction(async (tx) => {
      const slot = await this.lockDoctorForSlot(tx, slotId);
      const endOfWindow = cairoMidnight(
        offsetDay(cairoDay(new Date()), BOOKING_WINDOW_DAYS),
      );
      const [listing] = await tx
        .select({
          feePiastres: doctorClinics.feePiastres,
          booked: sql<boolean>`${exists(bookedSlots(tx))}`,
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
      if (!listing || listing.booked) throw unavailable();

      const [current] = await tx
        .select()
        .from(slotHolds)
        .where(
          and(
            eq(slotHolds.slotId, slotId),
            eq(slotHolds.userId, userId),
            runningHold,
          ),
        )
        .limit(1);
      if (current) return { hold: current, slot, created: false };
      if (listing.held) throw unavailable();
      if (listing.feePiastres !== expectedFeePiastres)
        throw priceChanged(listing.feePiastres);

      const [hold] = await tx
        .insert(slotHolds)
        .values({
          slotId,
          userId,
          feePiastres: listing.feePiastres,
          createdAt: dbNow,
          expiresAt: sql`${dbNow} + make_interval(mins => ${HOLD_MINUTES})`,
        })
        .returning();
      return { hold, slot, created: true };
    });

    if (outcome.created)
      this.events.publish(
        createEvent('hold.created', {
          holdId: outcome.hold.id,
          slotId,
        }),
      );
    return this.view(outcome.hold, outcome.slot);
  }

  async read(userId: string, holdId: string) {
    const [record] = await this.db
      .select({
        hold: slotHolds,
        slot: slots,
        usable: sql<boolean>`(${slotHolds.closedAt} is null and
        ${slotHolds.expiresAt} > ${dbNow} and ${slots.startsAt} > ${dbNow})`,
      })
      .from(slotHolds)
      .innerJoin(slots, eq(slots.id, slotHolds.slotId))
      .where(and(eq(slotHolds.id, holdId), eq(slotHolds.userId, userId)));
    if (!record) throw holdNotFound();
    if (!record.usable) throw holdExpired();
    return this.view(record.hold, record.slot);
  }

  async release(userId: string, holdId: string) {
    const [hold] = await this.db
      .update(slotHolds)
      .set({ closedAt: dbNow, closeReason: 'released' })
      .where(
        and(
          eq(slotHolds.id, holdId),
          eq(slotHolds.userId, userId),
          runningHold,
        ),
      )
      .returning({ id: slotHolds.id, slotId: slotHolds.slotId });
    if (hold)
      this.events.publish(
        createEvent('hold.released', { holdId: hold.id, slotId: hold.slotId }),
      );
  }

  /**
   * BOOK-4 uses this when the patient taps Confirm, just before the card is charged.
   * Other appointment writers must guard the same doctor row first.
   */
  async lockForCheckout(tx: Transaction, userId: string, holdId: string) {
    const [owned] = await tx
      .select({ slotId: slotHolds.slotId })
      .from(slotHolds)
      .where(and(eq(slotHolds.id, holdId), eq(slotHolds.userId, userId)));
    if (!owned) throw holdNotFound();
    const slot = await this.lockDoctorForSlot(tx, owned.slotId);
    const [hold] = await tx
      .select({ hold: slotHolds })
      .from(slotHolds)
      .innerJoin(slots, eq(slots.id, slotHolds.slotId))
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
          eq(slotHolds.id, holdId),
          runningHold,
          gt(slots.startsAt, dbNow),
          eq(doctors.active, true),
          isNotNull(doctors.verifiedAt),
          eq(doctorClinics.active, true),
          eq(clinics.active, true),
          sql`not ${exists(bookedSlots(tx))}`,
        ),
      )
      .for('update', { of: [slotHolds, doctorClinics, clinics] });
    if (!hold) throw holdExpired();
    return this.view(hold.hold, slot);
  }

  /** Only checkout may call this after the provider reports a required 3-D Secure challenge. */
  async extendForThreeDS(userId: string, holdId: string) {
    return this.db.transaction(async (tx) => {
      const current = await this.lockForCheckout(tx, userId, holdId);
      if (current.extendedAt) return current;
      const [hold] = await tx
        .update(slotHolds)
        .set({
          extendedAt: dbNow,
          expiresAt: sql`${slotHolds.expiresAt} + make_interval(mins => ${EXTENSION_MINUTES})`,
        })
        .where(
          and(
            eq(slotHolds.id, holdId),
            runningHold,
            isNull(slotHolds.extendedAt),
          ),
        )
        .returning();
      if (!hold) throw holdExpired();
      return {
        ...current,
        extendedAt: hold.extendedAt,
        expiresAt: hold.expiresAt,
      };
    });
  }

  /** Call after lockForCheckout in the same transaction as the appointment insert. */
  async consumeForCheckout(tx: Transaction, userId: string, holdId: string) {
    const [hold] = await tx
      .update(slotHolds)
      .set({ closedAt: dbNow, closeReason: 'consumed' })
      .where(
        and(
          eq(slotHolds.id, holdId),
          eq(slotHolds.userId, userId),
          runningHold,
        ),
      )
      .returning({ id: slotHolds.id });
    if (!hold) throw holdExpired();
  }

  /**
   * Call when Confirm was tapped in time and the card is about to be charged. A hold in
   * its last seconds gets up to 30 more, so it can't end while Stripe is answering.
   */
  async keepWhileCharging(tx: Transaction, holdId: string) {
    await tx
      .update(slotHolds)
      .set({
        expiresAt: sql`greatest(${slotHolds.expiresAt}, ${dbNow} + make_interval(secs => ${CHARGING_SECONDS}))`,
      })
      .where(and(eq(slotHolds.id, holdId), runningHold));
  }

  async isRunning(holdId: string): Promise<boolean> {
    const [hold] = await this.db
      .select({ id: slotHolds.id })
      .from(slotHolds)
      .where(and(eq(slotHolds.id, holdId), runningHold));
    return hold !== undefined;
  }

  /**
   * The patient has paid: takes the slot for the appointment. Normally the hold is still
   * running. After a crash or a slow bank it may have ended; then the slot is taken only
   * if it is still free. Returns null when it can't be booked any more.
   */
  async takePaidSlot(tx: Transaction, userId: string, holdId: string) {
    const [owned] = await tx
      .select({ slotId: slotHolds.slotId })
      .from(slotHolds)
      .where(and(eq(slotHolds.id, holdId), eq(slotHolds.userId, userId)));
    if (!owned) return null;
    const slot = await this.lockDoctorForSlot(tx, owned.slotId);

    const [state] = await tx
      .select({
        ownHoldRunning: sql<boolean>`exists (select 1 from ${slotHolds}
          where ${slotHolds.id} = ${holdId} and ${runningHold})`,
        held: sql<boolean>`${exists(activeHolds(tx))}`,
        booked: sql<boolean>`${exists(bookedSlots(tx))}`,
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
          eq(slots.id, owned.slotId),
          gt(slots.startsAt, dbNow),
          eq(doctors.active, true),
          isNotNull(doctors.verifiedAt),
          eq(doctorClinics.active, true),
          eq(clinics.active, true),
        ),
      );
    const heldByOther = state?.held && !state.ownHoldRunning;
    if (!state || state.booked || heldByOther) return null;

    await tx
      .update(slotHolds)
      .set({ closedAt: dbNow, closeReason: 'consumed' })
      .where(and(eq(slotHolds.id, holdId), isNull(slotHolds.closedAt)));
    return slot;
  }

  onModuleInit() {
    this.timer = setInterval(() => {
      if (this.sweep) return;
      this.sweep = this.expireDue()
        .catch(() => this.logger.warn('Could not sweep expired slot holds'))
        .finally(() => {
          this.sweep = undefined;
        });
    }, 15_000);
    this.timer.unref();
  }

  async onModuleDestroy() {
    clearInterval(this.timer);
    await this.sweep;
  }

  async expireDue() {
    const expired = await this.db.transaction(async (tx) => {
      const due = await tx
        .select({ id: slotHolds.id })
        .from(slotHolds)
        .where(and(isNull(slotHolds.closedAt), lte(slotHolds.expiresAt, dbNow)))
        .orderBy(asc(slotHolds.expiresAt))
        .limit(100)
        .for('update', { skipLocked: true });
      if (!due.length) return [];
      return tx
        .update(slotHolds)
        .set({ closedAt: dbNow, closeReason: 'expired' })
        .where(
          inArray(
            slotHolds.id,
            due.map(({ id }) => id),
          ),
        )
        .returning({ id: slotHolds.id, slotId: slotHolds.slotId });
    });
    for (const hold of expired) {
      this.events.publish(
        createEvent('hold.expired', { holdId: hold.id, slotId: hold.slotId }),
      );
    }
  }

  private async lockDoctorForSlot(tx: Transaction, slotId: string) {
    const [slot] = await tx
      .select({
        id: slots.id,
        doctorId: slots.doctorId,
        clinicId: slots.clinicId,
        startsAt: slots.startsAt,
      })
      .from(slots)
      .innerJoin(doctors, eq(doctors.id, slots.doctorId))
      .where(eq(slots.id, slotId))
      .for('update', { of: [doctors, slots] });
    if (!slot) throw unavailable();
    return slot;
  }

  private view(
    hold: typeof slotHolds.$inferSelect,
    slot: Pick<typeof slots.$inferSelect, 'doctorId' | 'clinicId' | 'startsAt'>,
  ) {
    return {
      id: hold.id,
      slotId: hold.slotId,
      doctorId: slot.doctorId,
      clinicId: slot.clinicId,
      startsAt: slot.startsAt,
      createdAt: hold.createdAt,
      expiresAt: hold.expiresAt,
      extendedAt: hold.extendedAt,
      feePiastres: hold.feePiastres,
      currency: 'EGP' as const,
    };
  }
}
