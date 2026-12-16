import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import {
  clinics,
  doctorClinics,
  doctors,
  medicalArticles,
  specialties,
} from '../src/database/schema';

function demoId(value: number) {
  return `da000000-0000-4000-8000-${String(value).padStart(12, '0')}`;
}

async function seed() {
  const url = process.env.DATABASE_URL;
  if (!url)
    throw new Error('Set DATABASE_URL before running the catalog seed.');
  const pool = new Pool({ connectionString: url });
  const db = drizzle(pool);

  try {
    await db.transaction(async (tx) => {
      const categories = [
        'Dentistry',
        'Cardiology',
        'Neurology',
        'Orthopedics',
        'Pediatrics',
      ];
      for (const [index, name] of categories.entries()) {
        await tx
          .insert(specialties)
          .values({ id: demoId(index + 1), name })
          .onConflictDoNothing();
      }
      const specialtyByName = new Map(
        (await tx.select().from(specialties)).map(({ id, name }) => [name, id]),
      );
      await tx
        .insert(clinics)
        .values([
          { id: demoId(20), name: 'Cairo Demo Clinic' },
          { id: demoId(21), name: 'Giza Demo Clinic' },
        ])
        .onConflictDoNothing();

      const verifiedAt = new Date();
      const demoDoctors = [
        {
          id: demoId(30),
          name: 'Sara Mahmoud',
          specialty: 'Dentistry',
          rating: 480,
          activity: 90,
        },
        {
          id: demoId(31),
          name: 'Ahmed Khaled',
          specialty: 'Cardiology',
          rating: 495,
          activity: 75,
        },
        {
          id: demoId(32),
          name: 'Mariam Nabil',
          specialty: 'Neurology',
          rating: 480,
          activity: 110,
        },
      ];
      for (const [index, doctor] of demoDoctors.entries()) {
        const specialtyId = specialtyByName.get(doctor.specialty);
        if (!specialtyId)
          throw new Error(`Seed specialty missing: ${doctor.specialty}`);
        await tx
          .insert(doctors)
          .values({
            id: doctor.id,
            name: doctor.name,
            specialtyId,
            verifiedAt,
            ratingHundredths: doctor.rating,
            completedVisitCount: doctor.activity,
            ratingCount: 20,
          })
          .onConflictDoNothing();
        await tx
          .insert(doctorClinics)
          .values([
            {
              doctorId: doctor.id,
              clinicId: demoId(20),
              feePiastres: 35000 + index * 15000,
            },
            {
              doctorId: doctor.id,
              clinicId: demoId(21),
              feePiastres: 50000 + index * 15000,
            },
          ])
          .onConflictDoNothing();
      }

      await tx
        .insert(medicalArticles)
        .values([
          {
            id: demoId(40),
            title: 'Getting ready for a first visit',
            summary: 'Organize your questions before the appointment.',
            content:
              'Write down what you would like to discuss and bring any records your clinic requested.',
            publishedAt: new Date('2025-01-01T12:00:00Z'),
          },
          {
            id: demoId(41),
            title: 'Understanding appointment confirmations',
            summary: 'Find the visit details you may need on the day.',
            content:
              'Check the appointment confirmation for the date, time, location, and clinic contact details.',
            publishedAt: new Date('2025-01-02T12:00:00Z'),
          },
        ])
        .onConflictDoNothing();
    });
    console.log('Catalog demo data seeded.');
  } finally {
    await pool.end();
  }
}

void seed().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
