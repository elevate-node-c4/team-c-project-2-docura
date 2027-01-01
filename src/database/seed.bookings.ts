// Adds sample bookings to every verified account: one upcoming, two completed (one with
// a prescription), one cancelled and one no-show.
// Run seed.doctors.ts and seed.filters.ts first. Safe to run again: it skips accounts
// that already have a prescription.
import { and, asc, eq, gt, isNotNull, notExists, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import PDFDocument from 'pdfkit';
import { activeHolds, bookedSlots } from '../modules/booking/slot-availability';
import {
  pdfBytes,
  toPdfAndImage,
} from '../modules/prescription/prescription-file';
import * as schema from './schema';

const { appointments, doctorClinics, prescriptions, slots, users } = schema;

process.loadEnvFile('config/.env.dev');
const db = drizzle(process.env.DATABASE_URL ?? '', { schema });

/** 10:00 in Cairo, `count` days from today. */
const days = (count: number) =>
  sql`((now() at time zone 'Africa/Cairo')::date + ${count}::int + time '10:00') at time zone 'Africa/Cairo'`;

function samplePrescription() {
  const page = new PDFDocument({ size: 'A5' });
  page.fontSize(20).text('SAMPLE PRESCRIPTION').moveDown();
  page.fontSize(12).text('For testing only. This is not a real prescription.');
  return pdfBytes(page);
}

async function seed() {
  const files = await toPdfAndImage(await samplePrescription());

  await db.transaction(async (tx) => {
    const listings = await tx
      .select()
      .from(doctorClinics)
      .where(eq(doctorClinics.active, true))
      .orderBy(asc(doctorClinics.doctorId), asc(doctorClinics.clinicId))
      .limit(4);
    if (listings.length < 4) throw new Error('Run seed.doctors.ts first');

    const patients = await tx
      .select({ id: users.id })
      .from(users)
      .where(
        and(
          isNotNull(users.emailVerifiedAt),
          notExists(
            tx
              .select({ id: prescriptions.id })
              .from(prescriptions)
              .innerJoin(
                appointments,
                eq(appointments.id, prescriptions.appointmentId),
              )
              .where(eq(appointments.userId, users.id)),
          ),
        ),
      );

    for (const { id: userId } of patients) {
      const visit = (i: number) => ({
        userId,
        doctorId: listings[i].doctorId,
        clinicId: listings[i].clinicId,
        feePiastres: listings[i].feePiastres,
      });
      const [withPrescription] = await tx
        .insert(appointments)
        .values([
          { ...visit(0), startsAt: days(-3), status: 'completed' },
          { ...visit(1), startsAt: days(-10), status: 'completed' },
          {
            ...visit(2),
            startsAt: days(-5),
            status: 'cancelled',
            cancelledAt: days(-6),
          },
          { ...visit(3), startsAt: days(-20), status: 'no_show' },
        ])
        .returning();
      await tx
        .insert(prescriptions)
        .values({ appointmentId: withPrescription.id, ...files });

      // More than 2 days away, so it can still be cancelled for free or moved.
      const [slot] = await tx
        .select()
        .from(slots)
        .where(
          and(
            gt(slots.startsAt, sql`now() + interval '2 days'`),
            notExists(bookedSlots(tx)),
            notExists(activeHolds(tx)),
          ),
        )
        .orderBy(asc(slots.startsAt), asc(slots.id))
        .limit(1);
      if (!slot) {
        console.log('No free slot for the upcoming one: run seed.filters.ts');
        continue;
      }
      await tx.insert(appointments).values({
        ...visit(0),
        doctorId: slot.doctorId,
        clinicId: slot.clinicId,
        startsAt: slot.startsAt,
        status: 'confirmed',
      });
    }
    console.log(`Added sample bookings to ${patients.length} accounts.`);
  });
}

seed()
  .catch((error) => {
    console.error('Seeding failed:', error);
    process.exitCode = 1;
  })
  .finally(() => db.$client.end());
