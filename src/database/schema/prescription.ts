import { pgTable, uuid } from 'drizzle-orm/pg-core';
import { appointments } from './catalog';
import { bytea, createdAt } from './column-types';

/**
 * The prescription of a completed appointment (BOOK-5). One file is uploaded, and it is
 * saved as a PDF and as an image, so the patient can download either one.
 *
 * These are medical files. They are kept in the database and not in a public folder,
 * so the only way to read one is through PrescriptionsService, which checks the owner.
 */
export const prescriptions = pgTable('prescriptions', {
  id: uuid('id').primaryKey().defaultRandom(),
  appointmentId: uuid('appointment_id')
    .notNull()
    .unique()
    .references(() => appointments.id),
  pdf: bytea('pdf').notNull(),
  image: bytea('image').notNull(), // always a JPEG
  createdAt: createdAt(),
});
