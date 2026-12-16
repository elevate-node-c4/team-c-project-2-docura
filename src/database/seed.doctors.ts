// Adds 60 sample doctors to your local database. Safe to run twice.
import { drizzle } from 'drizzle-orm/node-postgres';
import { clinics, doctorClinics, doctors, specialties } from './schema';

process.loadEnvFile('config/.env.dev');
const db = drizzle(process.env.DATABASE_URL ?? '');

const maleNames = ['Ahmed', 'Kareem', 'Omar', 'Youssef', 'Khaled'];
const femaleNames = ['Sara', 'Mona', 'Nour', 'Heba', 'Laila'];
const lastNames = ['Mahmoud', 'Khaled', 'Hassan', 'Adel', 'Samir', 'Fathy'];
const fees = [150, 300, 300, 450, 600, 900, 1200, 1800]; // EGP
const ratings = [4.8, 3.2, 4.5, 5, 2.9, 4.1, 3.7];

async function seed() {
  const existing = await db.select().from(doctors).limit(1);
  if (existing.length > 0) {
    console.log('There are doctors already. Nothing to do.');
    return;
  }

  // A transaction saves everything or nothing.
  await db.transaction(async (tx) => {
    const allClinics = await tx
      .insert(clinics)
      .values([
        { name: 'Al Shifa Clinic' },
        { name: 'Maadi Center' },
        { name: 'Dokki Hospital' },
      ])
      .returning();

    const allSpecialties = await tx
      .insert(specialties)
      .values([
        { name: 'Cardiology' },
        { name: 'Dentistry' },
        { name: 'Dermatology' },
        { name: 'ENT' },
        { name: 'Neurology' },
        { name: 'Ophthalmology' },
        { name: 'Orthopedics' },
        { name: 'Pediatrics' },
      ])
      .returning();

    let i = 0;
    for (const firstName of [...maleNames, ...femaleNames]) {
      for (const lastName of lastNames) {
        const [doctor] = await tx
          .insert(doctors)
          .values({
            name: `${firstName} ${lastName}`,
            specialtyId: allSpecialties[i % allSpecialties.length].id,
            ratingHundredths: Math.round(ratings[i % ratings.length] * 100),
            ratingCount: (i * 13) % 200,
            verifiedAt: i === 10 ? null : new Date(), // doctor 10 is not verified: must stay hidden
            active: i !== 20, // doctor 20 is deactivated: must stay hidden
          })
          .returning();

        const fee = fees[i % fees.length] * 100; // piasters
        await tx.insert(doctorClinics).values({
          doctorId: doctor.id,
          clinicId: allClinics[i % 3].id,
          feePiastres: fee,
        });

        // Every 5th doctor also works at a second clinic that costs 100 EGP more.
        if (i % 5 === 0) {
          await tx.insert(doctorClinics).values({
            doctorId: doctor.id,
            clinicId: allClinics[(i + 1) % 3].id,
            feePiastres: fee + 100 * 100,
          });
        }
        i++;
      }
    }
    console.log(`Added ${i} doctors.`);
  });
}

seed()
  .catch((error) => {
    console.error('Seeding failed:', error);
    process.exitCode = 1;
  })
  .finally(() => db.$client.end());
