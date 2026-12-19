import { Injectable, NotFoundException } from '@nestjs/common';
import {
  and,
  asc,
  desc,
  eq,
  exists,
  gt,
  gte,
  isNotNull,
  isNull,
  lt,
  lte,
  sql,
} from 'drizzle-orm';
import { type Database, InjectDb } from '../../database/database.module';
import {
  clinics,
  doctorClinics,
  doctorFavorites,
  doctorReviews,
  doctors,
  notifications,
  slots,
  specialties,
} from '../../database/schema';
import { CatalogCache } from '../catalog/catalog-cache.service';
import {
  activeHolds,
  bookedSlots,
  BOOKING_WINDOW_DAYS,
} from './slot-availability';
import {
  cairoDay,
  cairoMidnight,
  cairoPeriod,
  CAIRO,
  offsetDay,
} from './cairo-time';

const now = sql`statement_timestamp()`;

@Injectable()
export class DoctorProfileService {
  constructor(
    @InjectDb() private readonly db: Database,
    private readonly cache: CatalogCache,
  ) {}

  async profile(doctorId: string, userId?: string) {
    const clinics = await this.listings(doctorId).orderBy(
      asc(doctorClinics.clinicId),
    );
    if (!clinics.length) throw new NotFoundException('Doctor not found');

    const base = await this.cache.read('doctor-profile', doctorId, async () => {
      const [doctor] = await this.db
        .select({
          id: doctors.id,
          name: doctors.name,
          photoUrl: doctors.photoUrl,
          title: doctors.title,
          specialty: specialties.name,
          specialtyId: specialties.id,
          university: doctors.university,
          patientsCount: doctors.patientsCount,
          yearsOfExperience: doctors.yearsOfExperience,
          ratingHundredths: doctors.ratingHundredths,
          ratingCount: doctors.ratingCount,
          about: doctors.about,
          experience: doctors.professionalExperience,
          subspecialties: doctors.subspecialties,
          questionsAndAnswers: doctors.questionsAndAnswers,
        })
        .from(doctors)
        .innerJoin(specialties, eq(specialties.id, doctors.specialtyId))
        .where(eq(doctors.id, doctorId));
      if (!doctor) throw new NotFoundException('Doctor not found');
      const reviews = await this.db
        .select({
          id: doctorReviews.id,
          rating: doctorReviews.rating,
          comment: doctorReviews.comment,
          publishedAt: sql<string>`to_char(${doctorReviews.publishedAt} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')`,
        })
        .from(doctorReviews)
        .where(
          and(
            eq(doctorReviews.doctorId, doctorId),
            lte(doctorReviews.publishedAt, now),
          ),
        )
        .orderBy(desc(doctorReviews.publishedAt), asc(doctorReviews.id))
        .limit(10);
      const { ratingHundredths, ...details } = doctor;
      return { ...details, rating: ratingHundredths / 100, reviews };
    });
    const result = { ...base, clinics, canViewNotifications: Boolean(userId) };
    if (!userId) return result;

    const [[favorite], [unread]] = await Promise.all([
      this.db
        .select({ doctorId: doctorFavorites.doctorId })
        .from(doctorFavorites)
        .where(
          and(
            eq(doctorFavorites.userId, userId),
            eq(doctorFavorites.doctorId, doctorId),
          ),
        )
        .limit(1),
      this.db
        .select({ id: notifications.id })
        .from(notifications)
        .where(
          and(eq(notifications.userId, userId), isNull(notifications.readAt)),
        )
        .limit(1),
    ]);
    return {
      ...result,
      isFavorite: Boolean(favorite),
      hasUnreadNotifications: Boolean(unread),
    };
  }

  async schedule(doctorId: string, clinicId: string, selectedDate?: string) {
    const [clinic] = await this.listings(doctorId, clinicId).limit(1);
    if (!clinic) throw new NotFoundException('Doctor or clinic not found');
    const firstDate = cairoDay(new Date());
    const lastDate = offsetDay(firstDate, BOOKING_WINDOW_DAYS - 1);
    const endOfWindow = cairoMidnight(offsetDay(lastDate, 1));
    const date = selectedDate ?? firstDate;
    const byClinic = and(
      eq(slots.doctorId, doctorId),
      eq(slots.clinicId, clinicId),
    );

    const [days, selectedSlots] = await Promise.all([
      this.db
        .select({ startsAt: slots.startsAt })
        .from(slots)
        .where(
          and(
            byClinic,
            gt(slots.startsAt, now),
            lt(slots.startsAt, endOfWindow),
          ),
        )
        .orderBy(asc(slots.startsAt)),
      date >= firstDate && date <= lastDate
        ? this.db
            .select({
              id: slots.id,
              startsAt: slots.startsAt,
              endsAt: slots.endsAt,
              status: sql<'past' | 'booked' | 'held' | 'available'>`case
              when ${slots.startsAt} <= ${now} then 'past'
              when ${exists(bookedSlots(this.db))} then 'booked'
              when ${exists(activeHolds(this.db))} then 'held'
              else 'available' end`,
            })
            .from(slots)
            .where(
              and(
                byClinic,
                gte(slots.startsAt, cairoMidnight(date)),
                lt(slots.startsAt, cairoMidnight(offsetDay(date, 1))),
              ),
            )
            .orderBy(asc(slots.startsAt))
        : [],
    ]);
    const groups = { morning: [], afternoon: [], night: [] } as Record<
      'morning' | 'afternoon' | 'night',
      Array<(typeof selectedSlots)[number] & { available: boolean }>
    >;
    for (const slot of selectedSlots) {
      groups[cairoPeriod(slot.startsAt)].push({
        ...slot,
        available: slot.status === 'available',
      });
    }
    return {
      clinic,
      date,
      timeZone: CAIRO,
      firstDate,
      lastDate,
      workingDates: [
        ...new Set(days.map(({ startsAt }) => cairoDay(startsAt))),
      ],
      groups,
    };
  }

  private listings(doctorId: string, clinicId?: string) {
    return this.db
      .select({
        id: clinics.id,
        name: clinics.name,
        placeType: clinics.placeType,
        feePiastres: doctorClinics.feePiastres,
        currency: sql<'EGP'>`'EGP'`,
      })
      .from(doctorClinics)
      .innerJoin(doctors, eq(doctors.id, doctorClinics.doctorId))
      .innerJoin(clinics, eq(clinics.id, doctorClinics.clinicId))
      .where(
        and(
          eq(doctorClinics.doctorId, doctorId),
          clinicId ? eq(clinics.id, clinicId) : undefined,
          eq(doctors.active, true),
          isNotNull(doctors.verifiedAt),
          eq(doctorClinics.active, true),
          eq(clinics.active, true),
        ),
      );
  }
}
