// Adds 3 sample questions (Ask a Doctor) to every verified account that has none: one
// with an answer, one that is waiting, and one that waited more than 24 hours.
// Run seed.doctors.ts first, and set HEALTH_DATA_SECRET. Safe to run again.
import { ConfigService } from '@nestjs/config';
import { and, asc, eq, isNotNull, notExists, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { HealthCipher } from '../modules/assistant/ask-doctor/health-cipher';
import * as schema from './schema';

const { doctorQuestions, specialties, users } = schema;

process.loadEnvFile('config/.env.dev');
const db = drizzle(process.env.DATABASE_URL ?? '', { schema });

const hoursAgo = (count: number) => sql`now() - ${count} * interval '1 hour'`;

async function seed() {
  if (!process.env.HEALTH_DATA_SECRET) {
    throw new Error('Set HEALTH_DATA_SECRET in config/.env.dev first');
  }
  const cipher = new HealthCipher(new ConfigService());
  const question = (concern: string, symptoms: string) =>
    cipher.encrypt(
      JSON.stringify({ concern, symptoms, gender: 'male', age: 30 }),
    );

  const [specialty] = await db
    .select({ id: specialties.id })
    .from(specialties)
    .orderBy(asc(specialties.name))
    .limit(1);
  if (!specialty) throw new Error('Run seed.doctors.ts first');

  const patients = await db
    .select({ id: users.id })
    .from(users)
    .where(
      and(
        isNotNull(users.emailVerifiedAt),
        notExists(
          db
            .select({ id: doctorQuestions.id })
            .from(doctorQuestions)
            .where(eq(doctorQuestions.userId, users.id)),
        ),
      ),
    );

  for (const { id: userId } of patients) {
    const sample = { userId, specialtyId: specialty.id };
    await db.insert(doctorQuestions).values([
      {
        ...sample,
        question: question('Sample: answered', 'This question has an answer.'),
        status: 'answered',
        answer: cipher.encrypt('SAMPLE ANSWER. For testing only.'),
        answeredAt: hoursAgo(40),
        createdAt: hoursAgo(48),
      },
      {
        ...sample,
        question: question('Sample: waiting', 'Asked one hour ago.'),
        createdAt: hoursAgo(1),
      },
      {
        ...sample,
        question: question('Sample: too late', 'Asked 25 hours ago.'),
        createdAt: hoursAgo(25),
      },
    ]);
  }
  console.log(`Added sample questions to ${patients.length} accounts.`);
}

seed()
  .catch((error) => {
    console.error('Seeding failed:', error);
    process.exitCode = 1;
  })
  .finally(() => db.$client.end());
