import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  foreignKey,
  index,
  integer,
  pgTable,
  primaryKey,
  smallint,
  text,
  uuid,
} from 'drizzle-orm/pg-core';
import { users } from './auth';
import { createdAt, timestamptz } from './column-types';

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
    verifiedAt: timestamptz('verified_at'),
    active: boolean('active').notNull().default(true),
    ratingHundredths: smallint('rating_hundredths').notNull().default(0),
    ratingCount: integer('rating_count').notNull().default(0),
    completedVisitCount: integer('completed_visit_count').notNull().default(0),
  },
  (t) => [
    check('doctors_rating_range', sql`${t.ratingHundredths} between 0 and 500`),
    check(
      'doctors_nonnegative_counts',
      sql`${t.ratingCount} >= 0 and ${t.completedVisitCount} >= 0`,
    ),
    index('doctors_name_trgm').using('gin', sql`lower(${t.name}) gin_trgm_ops`),
  ],
);

export const clinics = pgTable('clinics', {
  id: uuid('id').primaryKey().defaultRandom(),
  name: text('name').notNull(),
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
  },
  (t) => [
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
  ],
);

export const notifications = pgTable(
  'notifications',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    readAt: timestamptz('read_at'),
    createdAt: createdAt(),
  },
  (t) => [
    index('notifications_unread_by_user')
      .on(t.userId)
      .where(sql`${t.readAt} IS NULL`),
  ],
);
