import './support/test-env'; // must come before AppModule
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import request from 'supertest';
import type { App } from 'supertest/types';
import { AppModule } from '../src/app.module';
import {
  clinics,
  doctorClinics,
  doctors,
  specialties,
} from '../src/database/schema';
import { REDIS } from '../src/redis/redis.module';
import { FakeRedis } from './support/fake-redis';
import { dropTestDatabase, resetTestDatabase } from './support/test-database';
import { testDatabaseUrl } from './support/test-env';

/** CAT-3: search results, sorting and the empty state. */

interface SearchBody {
  code: string;
  message: string;
  data: {
    doctors: {
      id: string;
      name: string;
      photoUrl: string | null;
      specialty: string;
      specialtyId: string;
      rating: number;
      ratingCount: number;
      consultationFee: { amount: number; currency: string };
    }[];
    pagination: {
      page: number;
      limit: number;
      total: number;
      totalPages: number;
    };
    applied: { q: string | null; specialtyId: string | null; sort: string };
  };
}

interface NewDoctor {
  name: string;
  specialtyId: string;
  rating?: number;
  reviews?: number;
  isVerified?: boolean;
  isActive?: boolean;
  // One entry per clinic. The fee is in EGP.
  fees: { fee: number; isActive?: boolean }[];
}

const db = drizzle(testDatabaseUrl);
let app: INestApplication<App>;
let clinicIds: string[];
let cardiologyId: string;
let dentistryId: string;

async function addDoctor(doctor: NewDoctor) {
  const [saved] = await db
    .insert(doctors)
    .values({
      name: doctor.name,
      specialtyId: doctor.specialtyId,
      ratingHundredths: (doctor.rating ?? 4) * 100,
      ratingCount: doctor.reviews ?? 10,
      verifiedAt: doctor.isVerified === false ? null : new Date(),
      active: doctor.isActive ?? true,
    })
    .returning();

  for (const [i, { fee, isActive }] of doctor.fees.entries()) {
    await db.insert(doctorClinics).values({
      doctorId: saved.id,
      clinicId: clinicIds[i],
      feePiastres: fee * 100,
      active: isActive ?? true,
    });
  }
}

/** Calls GET /api/catalog/doctors without a token, like a guest. */
async function search(query: Record<string, string | number> = {}) {
  const res = await request(app.getHttpServer())
    .get('/api/catalog/doctors')
    .query(query)
    .expect(200);
  return res.body as SearchBody;
}

const namesOf = (body: SearchBody) => body.data.doctors.map((d) => d.name);
const feesOf = (body: SearchBody) =>
  body.data.doctors.map((d) => d.consultationFee.amount);

beforeAll(async () => {
  await resetTestDatabase();
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(REDIS)
    .useValue(new FakeRedis())
    .compile();
  app = moduleRef.createNestApplication({ logger: false });
  await app.init();
});

afterAll(async () => {
  await app?.close();
  await db.$client.end();
  await dropTestDatabase();
});

// Every test starts with the same doctors, so tests cannot affect each other.
beforeEach(async () => {
  await db.execute(
    sql`TRUNCATE ${clinics}, ${specialties}, ${doctors} CASCADE`,
  );

  const newClinics = await db
    .insert(clinics)
    .values([{ name: 'Clinic A' }, { name: 'Clinic B' }])
    .returning();
  clinicIds = newClinics.map((clinic) => clinic.id);

  const [dentistry, cardiology] = await db
    .insert(specialties)
    .values([{ name: 'Dentistry' }, { name: 'Cardiology' }])
    .returning();
  dentistryId = dentistry.id;
  cardiologyId = cardiology.id;

  // Four doctors that patients can see.
  await addDoctor({
    name: 'Sara Mahmoud',
    specialtyId: cardiologyId,
    rating: 4.8,
    reviews: 200,
    fees: [{ fee: 500 }, { fee: 100, isActive: false }], // the 100 EGP clinic is closed
  });
  await addDoctor({
    name: 'Mona Hassan',
    specialtyId: dentistryId,
    rating: 4,
    reviews: 50,
    fees: [{ fee: 300 }],
  });
  await addDoctor({
    name: 'Ahmed Khaled',
    specialtyId: dentistryId,
    rating: 5,
    reviews: 1, // a perfect rating, but from only one patient
    fees: [{ fee: 250 }],
  });
  await addDoctor({
    name: 'Omar Adel',
    specialtyId: cardiologyId,
    rating: 3,
    reviews: 20,
    fees: [{ fee: 900 }, { fee: 700 }], // works at two clinics
  });

  // Three doctors that must stay hidden.
  await addDoctor({
    name: 'Laila Unverified',
    specialtyId: cardiologyId,
    isVerified: false,
    fees: [{ fee: 200 }],
  });
  await addDoctor({
    name: 'Youssef Deactivated',
    specialtyId: cardiologyId,
    isActive: false,
    fees: [{ fee: 200 }],
  });
  await addDoctor({
    name: 'Nour Noclinic',
    specialtyId: cardiologyId,
    fees: [{ fee: 200, isActive: false }],
  });
});

describe('Doctor cards', () => {
  it('show the photo, name, specialty, rating and fee in EGP', async () => {
    const body = await search({ q: 'Sara' });

    expect(body.code).toBe('DOCTORS_FOUND');
    expect(body.data.doctors).toEqual([
      {
        id: expect.any(String) as string,
        name: 'Sara Mahmoud',
        photoUrl: null,
        specialty: 'Cardiology',
        specialtyId: cardiologyId,
        rating: 4.8,
        ratingCount: 200,
        consultationFee: { amount: 500, currency: 'EGP' },
      },
    ]);
  });

  it('show the lowest fee when a doctor works at two clinics', async () => {
    const body = await search({ q: 'Omar' });
    expect(feesOf(body)).toEqual([700]);
  });
});

describe('Search', () => {
  it('finds a doctor by part of the name, in any letter case', async () => {
    const body = await search({ q: 'mahMOUD' });
    expect(namesOf(body)).toEqual(['Sara Mahmoud']);
  });

  it('finds doctors by specialty name', async () => {
    const body = await search({ q: 'cardio' });
    expect(namesOf(body)).toEqual(['Sara Mahmoud', 'Omar Adel']);
  });

  it('shows one specialty when a category is tapped', async () => {
    const body = await search({ specialtyId: dentistryId });
    expect(namesOf(body)).toEqual(['Mona Hassan', 'Ahmed Khaled']);
  });

  it('can use text, category and sort together', async () => {
    const body = await search({
      q: 'a',
      specialtyId: cardiologyId,
      sort: 'price_high_to_low',
    });
    expect(namesOf(body)).toEqual(['Omar Adel', 'Sara Mahmoud']);
  });

  it.each(['Unverified', 'Deactivated', 'Noclinic'])(
    'never shows the hidden doctor "%s"',
    async (name) => {
      const body = await search({ q: name });
      expect(body.data.doctors).toEqual([]);
    },
  );

  it.each(['%', '_'])('treats %s as a normal character', async (q) => {
    const body = await search({ q });
    expect(body.data.doctors).toEqual([]);
  });
});

describe('Sorting', () => {
  it('uses Most Recommended when no sort is sent', async () => {
    const body = await search();

    // Ahmed has 5 stars from one patient, so he does not come first.
    expect(namesOf(body)).toEqual([
      'Sara Mahmoud',
      'Mona Hassan',
      'Ahmed Khaled',
      'Omar Adel',
    ]);
    expect(body.data.applied.sort).toBe('recommended');
  });

  it('sorts by price from low to high', async () => {
    const body = await search({ sort: 'price_low_to_high' });
    expect(feesOf(body)).toEqual([250, 300, 500, 700]);
  });

  it('sorts by price from high to low', async () => {
    const body = await search({ sort: 'price_high_to_low' });
    expect(feesOf(body)).toEqual([700, 500, 300, 250]);
  });
});

describe('Pages', () => {
  it('returns the page that was asked for', async () => {
    const body = await search({ sort: 'price_low_to_high', page: 2, limit: 3 });

    expect(feesOf(body)).toEqual([700]);
    expect(body.data.pagination).toEqual({
      page: 2,
      limit: 3,
      total: 4,
      totalPages: 2,
    });
  });

  it.each(['recommended', 'price_low_to_high', 'price_high_to_low'])(
    'never repeats or skips a doctor when many are equal (%s)',
    async (sort) => {
      // 30 doctors with the same fee and the same rating.
      for (let i = 1; i <= 30; i++) {
        await addDoctor({
          name: `Twin ${i}`,
          specialtyId: dentistryId,
          fees: [{ fee: 400 }],
        });
      }

      const ids: string[] = [];
      for (let page = 1; page <= 5; page++) {
        const body = await search({ q: 'Twin', sort, page, limit: 7 });
        ids.push(...body.data.doctors.map((d) => d.id));
      }

      expect(ids).toHaveLength(30);
      expect(new Set(ids).size).toBe(30); // a Set removes repeated ids
    },
  );

  it('returns an empty list after the last page', async () => {
    const body = await search({ page: 99 });
    expect(body.data.doctors).toEqual([]);
    expect(body.data.pagination.total).toBe(4);
  });
});

describe('Empty state', () => {
  it('answers 200 with the message, and keeps the search and the sort', async () => {
    const body = await search({
      q: 'zzzz',
      specialtyId: dentistryId,
      sort: 'price_low_to_high',
    });

    expect(body).toEqual({
      code: 'NO_DOCTORS_FOUND',
      message:
        'No results found! Try adjusting your search to find what you are looking for',
      data: {
        doctors: [],
        pagination: { page: 1, limit: 10, total: 0, totalPages: 0 },
        applied: {
          q: 'zzzz',
          sort: 'price_low_to_high',
          gender: [],
          availability: [],
          place: [],
          title: [],
          governorateId: null,
          cityId: null,
          specialtyId: dentistryId,
          minPrice: null,
          maxPrice: null,
          minRating: null,
        },
      },
    });
  });
});

describe('Wrong input', () => {
  it.each([
    ['sort', 'cheap'],
    ['page', '0'],
    ['page', 'abc'],
    ['limit', '51'],
    ['specialtyId', '5'],
    ['color', 'red'], // not a field we know
  ])('%s=%s answers 400 and names the field', async (field, value) => {
    const res = await request(app.getHttpServer())
      .get('/api/catalog/doctors')
      .query({ [field]: value })
      .expect(400);

    expect(res.body).toMatchObject({
      code: 'VALIDATION_FAILED',
      errors: [{ field }],
    });
  });

  it('refuses search text that is too long or has a hidden character', async () => {
    for (const q of ['a'.repeat(121), '\0']) {
      const res = await request(app.getHttpServer())
        .get('/api/catalog/doctors')
        .query({ q })
        .expect(400);
      expect(res.body).toMatchObject({ errors: [{ field: 'q' }] });
    }
  });
});

describe('Closed clinics', () => {
  it('hides a doctor whose only clinic is closed', async () => {
    await db.update(clinics).set({ active: false });
    const body = await search();
    expect(body.data.doctors).toEqual([]);
  });
});
