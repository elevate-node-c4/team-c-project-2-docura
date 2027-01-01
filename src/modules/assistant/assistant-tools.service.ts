import { Injectable } from '@nestjs/common';
import { and, eq, gt, isNotNull, lt, notExists, sql } from 'drizzle-orm';
import { InjectDb, type Database } from '../../database/database.module';
import {
  appointments,
  clinics,
  doctorClinics,
  doctors,
  slots,
  specialties,
} from '../../database/schema';
import {
  activeHolds,
  bookedSlots,
  BOOKING_WINDOW_DAYS,
} from '../booking/slot-availability';
import { cairoDay, cairoMidnight, offsetDay } from '../booking/cairo-time';

@Injectable()
export class AssistantTools {
  constructor(@InjectDb() private readonly db: Database) {}
  upcoming(userId: string) {
    return this.db
      .select({
        doctor: doctors.name,
        clinic: clinics.name,
        startsAt: appointments.startsAt,
      })
      .from(appointments)
      .innerJoin(doctors, eq(appointments.doctorId, doctors.id))
      .innerJoin(clinics, eq(appointments.clinicId, clinics.id))
      .where(
        and(
          eq(appointments.userId, userId),
          eq(appointments.status, 'confirmed'),
          gt(appointments.startsAt, sql`statement_timestamp()`),
        ),
      )
      .orderBy(appointments.startsAt)
      .limit(3);
  }
  specialties() {
    return this.db
      .select({ id: specialties.id, name: specialties.name })
      .from(specialties)
      .orderBy(specialties.name);
  }
  listings(specialtyId?: string, name?: string) {
    const end = cairoMidnight(
      offsetDay(cairoDay(new Date()), BOOKING_WINDOW_DAYS),
    );
    const next = this.db
      .select({ start: slots.startsAt })
      .from(slots)
      .where(
        and(
          eq(slots.doctorId, doctors.id),
          eq(slots.clinicId, clinics.id),
          gt(slots.startsAt, sql`statement_timestamp()`),
          lt(slots.startsAt, end),
          notExists(activeHolds(this.db)),
          notExists(bookedSlots(this.db)),
        ),
      )
      .orderBy(slots.startsAt)
      .limit(1)
      .as('next');
    return this.db
      .select({
        doctorId: doctors.id,
        doctor: doctors.name,
        clinicId: clinics.id,
        clinic: clinics.name,
        feePiastres: doctorClinics.feePiastres,
        startsAt: next.start,
      })
      .from(doctors)
      .innerJoin(doctorClinics, eq(doctorClinics.doctorId, doctors.id))
      .innerJoin(clinics, eq(doctorClinics.clinicId, clinics.id))
      .leftJoinLateral(next, sql`true`)
      .where(
        and(
          eq(doctors.active, true),
          isNotNull(doctors.verifiedAt),
          eq(clinics.active, true),
          eq(doctorClinics.active, true),
          specialtyId ? eq(doctors.specialtyId, specialtyId) : undefined,
          name
            ? eq(sql`lower(${doctors.name})`, name.toLowerCase())
            : undefined,
        ),
      )
      .orderBy(next.start, doctors.name, clinics.id)
      .limit(3);
  }
}
