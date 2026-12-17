// Adds the sample data that the filters need: cities, place types, genders, titles
// and free slots for the next 7 days. Run seed.doctors.ts first.
// Safe to run again. Run it again when the slots are over.
import { eq, isNull, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import {
  cities,
  clinics,
  doctorClinics,
  doctors,
  governorates,
  slots,
} from './schema';

process.loadEnvFile('config/.env.dev');
const db = drizzle(process.env.DATABASE_URL ?? '');

const places = [
  { governorate: 'Cairo', cities: ['Nasr City', 'Maadi'] },
  { governorate: 'Giza', cities: ['Dokki', '6th of October'] },
  { governorate: 'Alexandria', cities: ['Smouha', 'Sidi Gaber'] },
];
const femaleNames = ['Sara', 'Mona', 'Nour', 'Heba', 'Laila', 'Mariam'];
const titles = ['professor', 'consultant', 'specialist'] as const;
const times = ['10:00', '14:00', '19:00', '23:00']; // Cairo time

function placeTypeOf(clinicName: string) {
  if (clinicName.includes('Hospital')) return 'hospital';
  if (clinicName.includes('Center')) return 'center';
  return 'clinic';
}

async function seed() {
  // A transaction saves everything or nothing.
  await db.transaction(async (tx) => {
    // 1. Governorates and their cities.
    for (const place of places) {
      await tx
        .insert(governorates)
        .values({ name: place.governorate })
        .onConflictDoNothing();
      const [governorate] = await tx
        .select()
        .from(governorates)
        .where(eq(governorates.name, place.governorate));
      for (const name of place.cities) {
        await tx
          .insert(cities)
          .values({ name, governorateId: governorate.id })
          .onConflictDoNothing();
      }
    }

    // 2. Clinics: "Maadi Center" is in Maadi. Other clinics get the next city.
    const allCities = await tx.select().from(cities).orderBy(cities.name);
    const newClinics = await tx
      .select()
      .from(clinics)
      .where(isNull(clinics.cityId))
      .orderBy(clinics.name);
    for (const [i, clinic] of newClinics.entries()) {
      const city =
        allCities.find((c) => clinic.name.includes(c.name)) ??
        allCities[i % allCities.length];
      await tx
        .update(clinics)
        .set({ cityId: city.id, placeType: placeTypeOf(clinic.name) })
        .where(eq(clinics.id, clinic.id));
    }

    // 3. Doctors: a gender and a title.
    const newDoctors = await tx
      .select()
      .from(doctors)
      .where(isNull(doctors.gender))
      .orderBy(doctors.name);
    for (const [i, doctor] of newDoctors.entries()) {
      const firstName = doctor.name.split(' ')[0];
      await tx
        .update(doctors)
        .set({
          gender: femaleNames.includes(firstName) ? 'female' : 'male',
          title: titles[i % titles.length],
        })
        .where(eq(doctors.id, doctor.id));
    }

    // 4. Free slots. Every 4th doctor has no slots today, and every 5th has none
    // tomorrow, so the Today and Tomorrow filters show different doctors.
    const listings = await tx
      .select()
      .from(doctorClinics)
      .orderBy(doctorClinics.doctorId, doctorClinics.clinicId);
    const allDoctors = await tx
      .select({ id: doctors.id })
      .from(doctors)
      .orderBy(doctors.name);
    let added = 0;
    for (const { doctorId, clinicId } of listings) {
      const i = allDoctors.findIndex((doctor) => doctor.id === doctorId);
      for (let day = 0; day < 7; day++) {
        if (day === 0 && i % 4 === 0) continue;
        if (day === 1 && i % 5 === 0) continue;

        const newSlots = times.map((time) => {
          const start = sql`((now() at time zone 'Africa/Cairo')::date + ${day}::int + ${time}::time) at time zone 'Africa/Cairo'`;
          return {
            doctorId,
            clinicId,
            startsAt: start,
            endsAt: sql`${start} + interval '30 minutes'`,
          };
        });
        const saved = await tx
          .insert(slots)
          .values(newSlots)
          .onConflictDoNothing()
          .returning({ id: slots.id });
        added += saved.length;
      }
    }
    console.log(
      `Updated ${newClinics.length} clinics and ${newDoctors.length} doctors. Added ${added} slots.`,
    );
  });
}

seed()
  .catch((error) => {
    console.error('Seeding failed:', error);
    process.exitCode = 1;
  })
  .finally(() => db.$client.end());
