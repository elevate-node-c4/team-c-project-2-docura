import { Injectable } from '@nestjs/common';
import { and, asc, count, desc, eq, ne, type SQL, sql } from 'drizzle-orm';
import { type Database, InjectDb } from '../../database/database.module';
import {
  appointments,
  cities,
  clinics,
  doctorClinics,
  doctors,
  prescriptions,
  refunds,
  specialties,
} from '../../database/schema';
import { appointmentNotFound } from './appointment-changes.errors';
import { isCompleted, isUpcoming } from './appointment-status';
import { canRescheduleAt, REFUND_BUSINESS_DAYS } from './cancellation-policy';
import type { MyBookingsDto } from './my-bookings.dto';

/** What each tab shows. A no-show is not a completed visit, so it is only in All. */
const TABS: Record<MyBookingsDto['tab'], SQL | undefined> = {
  all: ne(appointments.status, 'pending_payment'),
  upcoming: isUpcoming,
  completed: isCompleted,
  cancelled: eq(appointments.status, 'cancelled'),
};

@Injectable()
export class MyBookingsService {
  constructor(@InjectDb() private readonly db: Database) {}

  async list(userId: string, { tab, page, limit }: MyBookingsDto) {
    const inThisTab = and(eq(appointments.userId, userId), TABS[tab]);
    const [rows, [{ total }]] = await Promise.all([
      this.rows(inThisTab)
        .orderBy(desc(appointments.startsAt), asc(appointments.id))
        .limit(limit)
        .offset((page - 1) * limit),
      this.db.select({ total: count() }).from(appointments).where(inThisTab),
    ]);

    return {
      code: total > 0 ? 'BOOKINGS_FOUND' : 'NO_BOOKINGS',
      message:
        total > 0
          ? 'Your bookings'
          : 'you have no appointments yet! Start booking appointments',
      data: {
        tab,
        bookings: rows.map(toCard),
        pagination: {
          page,
          limit,
          total,
          totalPages: Math.ceil(total / limit),
        },
      },
    };
  }

  async one(userId: string, appointmentId: string) {
    const [row] = await this.rows(
      and(
        eq(appointments.id, appointmentId),
        eq(appointments.userId, userId),
        TABS.all,
      ),
    );
    if (!row) throw appointmentNotFound();
    return {
      code: 'BOOKING_FOUND',
      message: 'Your booking',
      data: toCard(row),
    };
  }

  /** Doctors that stopped working are not filtered out: old visits keep their names. */
  private rows(where: SQL | undefined) {
    return this.db
      .select({
        id: appointments.id,
        startsAt: appointments.startsAt,
        status: appointments.status,
        completed: sql<boolean>`${isCompleted}`,
        rescheduleCount: appointments.rescheduleCount,
        now: sql<Date>`now()`.mapWith(appointments.startsAt),
        doctor: {
          id: doctors.id,
          name: doctors.name,
          photoUrl: doctors.photoUrl,
          specialty: specialties.name,
        },
        clinic: { id: clinics.id, name: clinics.name, area: cities.name },
        refund: {
          status: refunds.status,
          amountPiastres: refunds.amountPiastres,
        },
        hasPrescription: sql<boolean>`${prescriptions.id} is not null`,
        canBookAgain: sql<boolean>`${doctors.active} and ${doctors.verifiedAt} is not null and ${doctorClinics.active} and ${clinics.active}`,
      })
      .from(appointments)
      .innerJoin(doctors, eq(doctors.id, appointments.doctorId))
      .innerJoin(specialties, eq(specialties.id, doctors.specialtyId))
      .innerJoin(clinics, eq(clinics.id, appointments.clinicId))
      .innerJoin(
        doctorClinics,
        and(
          eq(doctorClinics.doctorId, appointments.doctorId),
          eq(doctorClinics.clinicId, appointments.clinicId),
        ),
      )
      .leftJoin(cities, eq(cities.id, clinics.cityId))
      .leftJoin(refunds, eq(refunds.appointmentId, appointments.id))
      .leftJoin(prescriptions, eq(prescriptions.appointmentId, appointments.id))
      .where(where);
  }
}

type BookingRow = Awaited<ReturnType<MyBookingsService['rows']>>[number];

function toCard(row: BookingRow) {
  const { id, startsAt, doctor, clinic, refund } = row;
  return {
    id,
    startsAt,
    ...statusAndActions(row),
    doctor,
    clinic,
    refund: refund && {
      ...refund,
      currency: 'EGP' as const,
      expectedBusinessDays:
        refund.status === 'pending' ? REFUND_BUSINESS_DAYS : null,
    },
  };
}

/** The status decides the buttons. `enabled: false` means: show the button in grey. */
function statusAndActions(row: BookingRow) {
  if (row.completed) {
    return {
      status: 'completed',
      actions: [
        { type: 'DOWNLOAD_PRESCRIPTION', enabled: row.hasPrescription },
      ],
    };
  }
  if (row.status === 'cancelled') {
    return {
      status: 'cancelled',
      actions: [{ type: 'RE_BOOK', enabled: row.canBookAgain }],
    };
  }
  if (row.status === 'no_show') return { status: 'no_show', actions: [] };

  const canMove =
    row.rescheduleCount === 0 && canRescheduleAt(row.startsAt, row.now);
  return {
    status: 'upcoming',
    actions: [
      { type: 'CANCEL', enabled: true },
      { type: 'RESCHEDULE', enabled: canMove },
    ],
  };
}
