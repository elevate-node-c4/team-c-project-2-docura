import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  smallint,
  text,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';
import { users } from './auth';
import { createdAt, timestamptz } from './column-types';
import { doctorTitleEnum, genderEnum, placeTypeEnum } from './enums';
import { doctorQuestions } from './question';

export const specialties = pgTable(
  'specialties',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    name: text('name').notNull().unique(),
    iconUrl: text('icon_url'),
  },
  (t) => [
    index('specialties_name_trgm').using(
      'gin',
      sql`lower(${t.name}) gin_trgm_ops`,
    ),
  ],
);

export const doctors = pgTable(
  'doctors',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    specialtyId: uuid('specialty_id')
      .notNull()
      .references(() => specialties.id),
    name: text('name').notNull(),
    photoUrl: text('photo_url'),
    // Optional: a doctor without a gender or title is hidden only while that filter is used.
    gender: genderEnum('gender'),
    title: doctorTitleEnum('title'),
    verifiedAt: timestamptz('verified_at'),
    active: boolean('active').notNull().default(true),
    ratingHundredths: smallint('rating_hundredths').notNull().default(0),
    ratingCount: integer('rating_count').notNull().default(0),
    completedVisitCount: integer('completed_visit_count').notNull().default(0),
    university: text('university'),
    patientsCount: integer('patients_count').notNull().default(0),
    yearsOfExperience: integer('years_of_experience'),
    about: text('about'),
    professionalExperience: text('professional_experience'),
    subspecialties: text('subspecialties').array().notNull().default(sql`ARRAY[]::text[]`),
    questionsAndAnswers: jsonb('questions_and_answers').$type<{ question: string; answer: string }[]>()
      .notNull().default(sql`'[]'::jsonb`),
  },
  (t) => [
    check('doctors_rating_range', sql`${t.ratingHundredths} between 0 and 500`),
    check(
      'doctors_nonnegative_counts',
      sql`${t.ratingCount} >= 0 and ${t.completedVisitCount} >= 0 and ${t.patientsCount} >= 0 and ${t.yearsOfExperience} >= 0`,
    ),
    index('doctors_name_trgm').using('gin', sql`lower(${t.name}) gin_trgm_ops`),
  ],
);

export const governorates = pgTable('governorates', {
  id: uuid('id').primaryKey().defaultRandom(),
  name: text('name').notNull().unique(),
});

export const cities = pgTable(
  'cities',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    governorateId: uuid('governorate_id')
      .notNull()
      .references(() => governorates.id),
    name: text('name').notNull(),
  },
  (t) => [unique('cities_name_per_governorate').on(t.governorateId, t.name)],
);

export const clinics = pgTable('clinics', {
  id: uuid('id').primaryKey().defaultRandom(),
  name: text('name').notNull(),
  // Optional, like the doctor's gender and title. The city gives us the governorate.
  placeType: placeTypeEnum('place_type'),
  cityId: uuid('city_id').references(() => cities.id),
  active: boolean('active').notNull().default(true),
});

export const doctorClinics = pgTable(
  'doctor_clinics',
  {
    doctorId: uuid('doctor_id')
      .notNull()
      .references(() => doctors.id),
    clinicId: uuid('clinic_id')
      .notNull()
      .references(() => clinics.id),
    // Amounts are integer piastres, so price comparisons do not use floating point.
    feePiastres: integer('fee_piastres').notNull(),
    active: boolean('active').notNull().default(true),
  },
  (t) => [
    primaryKey({ columns: [t.doctorId, t.clinicId] }),
    check('doctor_clinics_nonnegative_fee', sql`${t.feePiastres} >= 0`),
  ],
);

// One time a patient can book with one doctor at one clinic.
// It is taken when an appointment at that time exists and is not cancelled.
export const slots = pgTable(
  'slots',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    doctorId: uuid('doctor_id').notNull(),
    clinicId: uuid('clinic_id').notNull(),
    startsAt: timestamptz('starts_at').notNull(),
    endsAt: timestamptz('ends_at').notNull(),
  },
  (t) => [
    foreignKey({
      name: 'slots_doctor_clinic_fk',
      columns: [t.doctorId, t.clinicId],
      foreignColumns: [doctorClinics.doctorId, doctorClinics.clinicId],
    }),
    unique('slots_one_per_time').on(t.doctorId, t.clinicId, t.startsAt),
    check('slots_end_after_start', sql`${t.endsAt} > ${t.startsAt}`),
  ],
);

export const medicalArticles = pgTable(
  'medical_articles',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    title: text('title').notNull(),
    summary: text('summary').notNull(),
    content: text('content').notNull(),
    coverUrl: text('cover_url'),
    publishedAt: timestamptz('published_at'),
  },
  (t) => [
    index('medical_articles_published_order')
      .on(t.publishedAt.desc(), t.id)
      .where(sql`${t.publishedAt} IS NOT NULL`),
  ],
);

export const doctorFavorites = pgTable(
  'doctor_favorites',
  {
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    doctorId: uuid('doctor_id')
      .notNull()
      .references(() => doctors.id),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.doctorId] })],
);

export const appointments = pgTable(
  'appointments',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    doctorId: uuid('doctor_id').notNull(),
    clinicId: uuid('clinic_id').notNull(),
    startsAt: timestamptz('starts_at').notNull(),
    status: text('status').notNull(),
    // The consultation fee the patient paid (frozen from the hold), in integer piastres.
    feePiastres: integer('fee_piastres').notNull().default(0),
    // An appointment may be rescheduled at most once (BOOK-7).
    rescheduleCount: smallint('reschedule_count').notNull().default(0),
    rescheduledAt: timestamptz('rescheduled_at'),
    cancelledAt: timestamptz('cancelled_at'),
  },
  (t) => [
    check('appointments_nonnegative_fee', sql`${t.feePiastres} >= 0`),
    check(
      'appointments_reschedule_once',
      sql`${t.rescheduleCount} between 0 and 1`,
    ),
    check(
      'appointments_status',
      sql`${t.status} in ('pending_payment', 'confirmed', 'completed', 'cancelled', 'no_show')`,
    ),
    foreignKey({
      name: 'appointments_doctor_clinic_fk',
      columns: [t.doctorId, t.clinicId],
      foreignColumns: [doctorClinics.doctorId, doctorClinics.clinicId],
    }),
    index('appointments_patient_status_time').on(
      t.userId,
      t.status,
      t.startsAt,
    ),
    // Used to check if a slot is already booked.
    index('appointments_doctor_time').on(t.doctorId, t.startsAt),
    // Used every minute to find the appointments that have to become completed.
    index('appointments_confirmed_by_time')
      .on(t.startsAt)
      .where(sql`${t.status} = 'confirmed'`),
  ],
);

export const notifications = pgTable(
  'notifications',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    // What the Notifications screen shows (Sprint 4). `type` is the event's name.
    type: text('type'),
    title: text('title'),
    body: text('body'),
    // Values for the app to fill into its own translated text (BR-46); title and body
    // above are the English fallback.
    params: jsonb('params').$type<Record<string, unknown>>(),
    appointmentId: uuid('appointment_id').references(() => appointments.id),
    questionId: uuid('question_id').references(() => doctorQuestions.id, {
      onDelete: 'cascade',
    }),
    // The event it was made from: the same event never makes two notifications.
    eventId: uuid('event_id').unique(),
    readAt: timestamptz('read_at'),
    createdAt: createdAt(),
  },
  (t) => [
    index('notifications_unread_by_user')
      .on(t.userId)
      .where(sql`${t.readAt} IS NULL`),
    index('notifications_by_question').on(t.questionId),
    // The inbox: one patient's notifications, newest first, paged without gaps.
    index('notifications_inbox').on(t.userId, t.createdAt, t.id),
  ],
);
