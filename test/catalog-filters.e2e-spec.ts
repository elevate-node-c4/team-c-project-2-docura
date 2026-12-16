import './support/test-env'; // must come before AppModule
import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { eq, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import request from 'supertest';
import type { App } from 'supertest/types';
import { AppModule } from '../src/app.module';
import {
  appointments,
  cities,
  clinics,
  doctorClinics,
  doctors,
  governorates,
  slots,
  specialties,
  users,
} from '../src/database/schema';
import { REDIS } from '../src/redis/redis.module';
import { FakeRedis } from './support/fake-redis';
import { dropTestDatabase, resetTestDatabase } from './support/test-database';
import { testDatabaseUrl } from './support/test-env';

/** CAT-4: filter doctors across nine criteria. */

interface SearchBody {
  code: string;
  data: {
    doctors: { id: string; name: string; rating: number }[];
    pagination: { total: number };
    applied: Record<string, unknown>;
  };
}

type Query = Record<string, string | number | string[]>;

const db = drizzle(testDatabaseUrl);
let app: INestApplication<App>;

// Ids of the rows that every test uses.
const cairo = randomUUID();
const giza = randomUUID();
const maadi = randomUUID();
const nasrCity = randomUUID();
const dokki = randomUUID();
const maadiClinic = randomUUID();
const nasrCenter = randomUUID();
const dokkiHospital = randomUUID();
const cardiology = randomUUID();
const dentistry = randomUUID();
const sara = randomUUID();
const mona = randomUUID();
const ahmed = randomUUID();
const omar = randomUUID();
const patient = randomUUID();

/** Sets the clock of the app. Only the date is fake, so the database still works. */
function setTime(time: string) {
  jest.useFakeTimers({
    now: new Date(time),
    doNotFake: [
      'hrtime',
      'nextTick',
      'performance',
      'queueMicrotask',
      'setImmediate',
      'clearImmediate',
      'setInterval',
      'clearInterval',
      'setTimeout',
      'clearTimeout',
    ],
  });
}

async function addSlot(doctorId: string, clinicId: string, time: string) {
  const startsAt = new Date(time);
  const endsAt = new Date(startsAt.getTime() + 30 * 60 * 1000);
  await db.insert(slots).values({ doctorId, clinicId, startsAt, endsAt });
}

async function book(
  doctorId: string,
  clinicId: string,
  time: string,
  status = 'confirmed',
) {
  await db.insert(appointments).values({
    userId: patient,
    doctorId,
    clinicId,
    startsAt: new Date(time),
    status,
  });
}

/** Calls GET /api/catalog/doctors without a token, like a guest. */
async function search(query: Query = {}) {
  const res = await request(app.getHttpServer())
    .get('/api/catalog/doctors')
    .query(query)
    .expect(200);
  return res.body as SearchBody;
}

/** The first names of the doctors that match, in A to Z order. */
async function found(query: Query) {
  const body = await search(query);
  return body.data.doctors.map((d) => d.name.split(' ')[0]).sort();
}

beforeAll(async () => {
  await resetTestDatabase();
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(REDIS)
    .useValue(new FakeRedis())
    .compile();
  app = moduleRef.createNestApplication({ logger: false });
  await app.init();
  await db.insert(users).values({
    id: patient,
    name: 'Test Patient',
    gender: 'female',
    email: 'patient@example.com',
    phone: '01000000000',
    passwordHash: 'not-a-real-hash',
  });
});

afterAll(async () => {
  await app?.close();
  await db.$client.end();
  await dropTestDatabase();
});

afterEach(() => {
  jest.useRealTimers();
});

// Every test starts with the same four doctors:
//
// | Name  | Gender | Title      | Specialty  | Stars | Fee  | Clinic                 |
// | Sara  | female | professor  | Cardiology | 4.8   | 500  | Maadi Clinic, Cairo    |
// | Mona  | female | consultant | Dentistry  | 3.0   | 1000 | Dokki Hospital, Giza   |
// | Ahmed | male   | specialist | Dentistry  | 2.9   | 300  | Nasr City Center, Cairo|
// | Omar  | male   | consultant | Cardiology | 5.0   | 1500 | Dokki Hospital, Giza   |
beforeEach(async () => {
  setTime('2026-12-16T08:00:00Z'); // 10:00 in Cairo

  await db.execute(
    sql`TRUNCATE ${governorates}, ${cities}, ${clinics}, ${specialties}, ${doctors}, ${slots}, ${appointments} CASCADE`,
  );
  await db.insert(governorates).values([
    { id: cairo, name: 'Cairo' },
    { id: giza, name: 'Giza' },
  ]);
  await db.insert(cities).values([
    { id: nasrCity, name: 'Nasr City', governorateId: cairo },
    { id: maadi, name: 'Maadi', governorateId: cairo },
    { id: dokki, name: 'Dokki', governorateId: giza },
  ]);
  await db.insert(clinics).values([
    {
      id: maadiClinic,
      name: 'Maadi Clinic',
      placeType: 'clinic',
      cityId: maadi,
    },
    {
      id: nasrCenter,
      name: 'Nasr City Center',
      placeType: 'center',
      cityId: nasrCity,
    },
    {
      id: dokkiHospital,
      name: 'Dokki Hospital',
      placeType: 'hospital',
      cityId: dokki,
    },
  ]);
  await db.insert(specialties).values([
    { id: cardiology, name: 'Cardiology' },
    { id: dentistry, name: 'Dentistry' },
  ]);

  const everyDoctor = { verifiedAt: new Date(), ratingCount: 10 };
  await db.insert(doctors).values([
    {
      ...everyDoctor,
      id: sara,
      name: 'Sara Mahmoud',
      gender: 'female',
      title: 'professor',
      specialtyId: cardiology,
      ratingHundredths: 480,
    },
    {
      ...everyDoctor,
      id: mona,
      name: 'Mona Hassan',
      gender: 'female',
      title: 'consultant',
      specialtyId: dentistry,
      ratingHundredths: 300,
    },
    {
      ...everyDoctor,
      id: ahmed,
      name: 'Ahmed Khaled',
      gender: 'male',
      title: 'specialist',
      specialtyId: dentistry,
      ratingHundredths: 290,
    },
    {
      ...everyDoctor,
      id: omar,
      name: 'Omar Adel',
      gender: 'male',
      title: 'consultant',
      specialtyId: cardiology,
      ratingHundredths: 500,
    },
  ]);
  await db.insert(doctorClinics).values([
    { doctorId: sara, clinicId: maadiClinic, feePiastres: 500 * 100 },
    { doctorId: mona, clinicId: dokkiHospital, feePiastres: 1000 * 100 },
    { doctorId: ahmed, clinicId: nasrCenter, feePiastres: 300 * 100 },
    { doctorId: omar, clinicId: dokkiHospital, feePiastres: 1500 * 100 },
  ]);
});

const everyone = ['Ahmed', 'Mona', 'Omar', 'Sara'];

describe('Gender, Place and Title', () => {
  it.each([
    ['gender', 'female', ['Mona', 'Sara']],
    ['gender', 'male', ['Ahmed', 'Omar']],
    ['place', 'clinic', ['Sara']],
    ['place', 'center', ['Ahmed']],
    ['place', 'hospital', ['Mona', 'Omar']],
    ['place', 'clinic,center', ['Ahmed', 'Sara']],
    ['title', 'professor', ['Sara']],
    ['title', 'consultant', ['Mona', 'Omar']],
    ['title', 'professor,specialist', ['Ahmed', 'Sara']],
  ])('%s=%s', async (filter, value, names) => {
    expect(await found({ [filter]: value })).toEqual(names);
  });

  it('also accepts the same field twice in the URL', async () => {
    expect(await found({ place: ['clinic', 'center'] })).toEqual([
      'Ahmed',
      'Sara',
    ]);
  });

  it.each([
    ['gender', ''],
    ['gender', 'male,female'],
    ['place', 'clinic,center,hospital'],
    ['title', 'professor,consultant,specialist'],
  ])('%s=%s shows everyone', async (filter, value) => {
    // Even a doctor and a clinic that have no details yet.
    await db.update(doctors).set({ gender: null, title: null });
    await db.update(clinics).set({ placeType: null });
    expect(await found({ [filter]: value })).toEqual(everyone);
  });

  it('does not remove a limit when one box is sent twice', async () => {
    expect(await found({ gender: 'male,male' })).toEqual(['Ahmed', 'Omar']);
  });
});

describe('Location and Specialty', () => {
  it('filters by governorate', async () => {
    expect(await found({ governorateId: cairo })).toEqual(['Ahmed', 'Sara']);
  });

  it('filters by city, with or without its governorate', async () => {
    expect(await found({ cityId: maadi })).toEqual(['Sara']);
    expect(await found({ governorateId: cairo, cityId: maadi })).toEqual([
      'Sara',
    ]);
  });

  it('filters by specialty', async () => {
    expect(await found({ specialtyId: dentistry })).toEqual(['Ahmed', 'Mona']);
  });

  it.each([
    ['a city in another governorate', dokki],
    ['a city that does not exist', randomUUID()],
  ])('refuses %s', async (_, cityId) => {
    const res = await request(app.getHttpServer())
      .get('/api/catalog/doctors')
      .query({ governorateId: cairo, cityId })
      .expect(400);

    expect(res.body).toMatchObject({
      code: 'CITY_NOT_IN_GOVERNORATE',
      errors: [
        {
          field: 'cityId',
          message: 'This city does not belong to the chosen governorate',
        },
      ],
    });
  });

  it('ignores a clinic where the doctor no longer works', async () => {
    await db.insert(doctorClinics).values({
      doctorId: sara,
      clinicId: dokkiHospital,
      feePiastres: 100 * 100,
      active: false,
    });
    expect(await found({ governorateId: giza })).toEqual(['Mona', 'Omar']);
  });

  it('ignores a closed clinic', async () => {
    await db.insert(doctorClinics).values({
      doctorId: sara,
      clinicId: dokkiHospital,
      feePiastres: 600 * 100,
    });
    await db
      .update(clinics)
      .set({ active: false })
      .where(eq(clinics.id, dokkiHospital));
    expect(await found({ governorateId: giza })).toEqual([]);
  });
});

describe('Price', () => {
  it.each([
    [{ minPrice: 500 }, ['Mona', 'Omar', 'Sara']],
    [{ minPrice: 501 }, ['Mona', 'Omar']],
    [{ maxPrice: 500 }, ['Ahmed', 'Sara']],
    [{ maxPrice: 499 }, ['Ahmed']],
    [{ maxPrice: 999 }, ['Ahmed', 'Sara']],
    [{ maxPrice: 1000 }, everyone], // 1000 means "1000 and above"
    [{ minPrice: 1000, maxPrice: 1000 }, ['Mona', 'Omar']],
    [{ minPrice: 300, maxPrice: 300 }, ['Ahmed']],
    [{ minPrice: 0, maxPrice: 0 }, []],
  ])('%j', async (query: Query, names) => {
    expect(await found(query)).toEqual(names);
  });

  it('uses the price on the card, which is the lowest fee', async () => {
    await db.insert(doctorClinics).values({
      doctorId: omar,
      clinicId: maadiClinic,
      feePiastres: 200 * 100,
    });
    expect(await found({ maxPrice: 250 })).toEqual(['Omar']);
    expect(await found({ minPrice: 1000 })).toEqual(['Mona']);
  });
});

describe('Rating', () => {
  it.each([
    [1, everyone],
    [3, ['Mona', 'Omar', 'Sara']], // 3.0 is in, 2.9 is out
    [4, ['Omar', 'Sara']],
    [5, ['Omar']],
  ])('%s stars and above', async (minRating, names) => {
    expect(await found({ minRating })).toEqual(names);
  });
});

describe('Availability', () => {
  // The clock says 16 December, 10:00 in Cairo (08:00 UTC).
  const today = '2026-12-16T12:00:00Z';
  const tomorrow = '2026-12-17T12:00:00Z';

  it('shows doctors with a free slot on the chosen day', async () => {
    await addSlot(sara, maadiClinic, today);
    await addSlot(ahmed, nasrCenter, tomorrow);
    await addSlot(omar, dokkiHospital, '2026-12-18T12:00:00Z'); // in two days

    expect(await found({ availability: 'today' })).toEqual(['Sara']);
    expect(await found({ availability: 'tomorrow' })).toEqual(['Ahmed']);
    expect(await found({ availability: 'today,tomorrow' })).toEqual([
      'Ahmed',
      'Sara',
    ]);
  });

  it.each(['', 'any_day', 'any_day,today'])(
    'availability=%s shows everyone',
    async (availability) => {
      expect(await found({ availability })).toEqual(everyone);
    },
  );

  it('does not count a slot in the past', async () => {
    await addSlot(sara, maadiClinic, '2026-12-16T07:59:00Z'); // 09:59
    await addSlot(sara, maadiClinic, '2026-12-16T08:00:00Z'); // 10:00, right now
    expect(await found({ availability: 'today' })).toEqual([]);
  });

  it.each(['pending_payment', 'confirmed'])(
    'does not count a booked slot (%s)',
    async (status) => {
      await addSlot(sara, maadiClinic, today);
      await book(sara, maadiClinic, today, status);
      expect(await found({ availability: 'today' })).toEqual([]);
    },
  );

  it('counts a slot again after the patient cancels', async () => {
    await addSlot(sara, maadiClinic, today);
    await book(sara, maadiClinic, today, 'cancelled');
    expect(await found({ availability: 'today' })).toEqual(['Sara']);
  });

  it('shows a doctor who is booked once but still has another free slot', async () => {
    await addSlot(sara, maadiClinic, today);
    await addSlot(sara, maadiClinic, '2026-12-16T13:00:00Z');
    await book(sara, maadiClinic, today);
    expect(await found({ availability: 'today' })).toEqual(['Sara']);
  });

  it('does not mix up the bookings of two doctors', async () => {
    await addSlot(mona, dokkiHospital, today);
    await addSlot(omar, dokkiHospital, today);
    await book(omar, dokkiHospital, today);
    expect(await found({ availability: 'today' })).toEqual(['Mona']);
  });

  it('does not offer a doctor who is booked at another clinic at that time', async () => {
    await db.insert(doctorClinics).values({
      doctorId: sara,
      clinicId: dokkiHospital,
      feePiastres: 600 * 100,
    });
    await addSlot(sara, maadiClinic, today);
    await addSlot(sara, dokkiHospital, today);
    await book(sara, dokkiHospital, today);
    expect(await found({ availability: 'today' })).toEqual([]);
  });

  it('uses the day in Cairo, not the day in UTC', async () => {
    setTime('2026-12-16T22:30:00Z'); // already 17 December, 00:30 in Cairo
    await addSlot(sara, maadiClinic, '2026-12-17T21:30:00Z'); // 17 Dec, 23:30 in Cairo
    await addSlot(ahmed, nasrCenter, '2026-12-17T22:00:00Z'); // 18 Dec, 00:00 in Cairo

    expect(await found({ availability: 'today' })).toEqual(['Sara']);
    expect(await found({ availability: 'tomorrow' })).toEqual(['Ahmed']);
  });

  it('is still right on the day the clocks change', async () => {
    // Summer time ends in Egypt on this night, so this day has 25 hours.
    setTime('2026-10-28T21:30:00Z'); // 29 October, 00:30 in Cairo
    await addSlot(sara, maadiClinic, '2026-10-29T21:30:00Z'); // 29 Oct, 23:30
    await addSlot(ahmed, nasrCenter, '2026-10-29T22:30:00Z'); // 30 Oct, 00:30

    expect(await found({ availability: 'today' })).toEqual(['Sara']);
    expect(await found({ availability: 'tomorrow' })).toEqual(['Ahmed']);
  });
});

describe('All filters together', () => {
  it('finds the doctor who matches all nine, with search and sort', async () => {
    await addSlot(sara, maadiClinic, '2026-12-16T12:00:00Z');
    const filters = {
      gender: 'female',
      availability: 'today',
      place: 'clinic',
      title: 'professor',
      governorateId: cairo,
      cityId: maadi,
      specialtyId: cardiology,
      minPrice: 400,
      maxPrice: 600,
      minRating: 4,
    };
    const query = { ...filters, q: 'sara', sort: 'price_low_to_high' };
    const body = await search(query);

    expect(body.data.doctors.map((d) => d.name)).toEqual(['Sara Mahmoud']);
    expect(body.data.pagination.total).toBe(1);
    // The app gets every filter back, so it can keep them on the screen.
    expect(body.data.applied).toEqual({
      ...query,
      gender: ['female'],
      availability: ['today'],
      place: ['clinic'],
      title: ['professor'],
    });
  });

  it('wants one clinic that matches all the clinic filters', async () => {
    // Sara works in Cairo and Giza, but today she is free only in Giza.
    await db.insert(doctorClinics).values({
      doctorId: sara,
      clinicId: dokkiHospital,
      feePiastres: 600 * 100,
    });
    await addSlot(sara, dokkiHospital, '2026-12-16T12:00:00Z');

    const availability = 'today';
    expect(await found({ availability, governorateId: cairo })).toEqual([]);
    expect(await found({ availability, governorateId: giza })).toEqual([
      'Sara',
    ]);
    expect(await found({ place: 'hospital', cityId: maadi })).toEqual([]);
  });

  it('never repeats a doctor on the next pages', async () => {
    // Every doctor works at all three clinics and has many free slots.
    for (const doctorId of [sara, mona, ahmed, omar]) {
      for (const clinicId of [maadiClinic, nasrCenter, dokkiHospital]) {
        await db
          .insert(doctorClinics)
          .values({ doctorId, clinicId, feePiastres: 400 * 100 })
          .onConflictDoNothing();
        await addSlot(doctorId, clinicId, '2026-12-16T12:00:00Z');
        await addSlot(doctorId, clinicId, '2026-12-16T13:00:00Z');
      }
    }

    const ids: string[] = [];
    for (let page = 1; page <= 4; page++) {
      const body = await search({ availability: 'today', page, limit: 1 });
      expect(body.data.pagination.total).toBe(4);
      ids.push(...body.data.doctors.map((d) => d.id));
    }
    expect(new Set(ids).size).toBe(4);
  });

  it('shows the empty state when nobody matches, and keeps the filters', async () => {
    const body = await search({ gender: 'male', title: 'professor' });
    expect(body.code).toBe('NO_DOCTORS_FOUND');
    expect(body.data.doctors).toEqual([]);
    expect(body.data.applied).toMatchObject({
      gender: ['male'],
      title: ['professor'],
    });
  });
});

describe('Wrong input', () => {
  it.each([
    ['gender', 'other'],
    ['gender', 'male,other'],
    ['availability', 'yesterday'],
    ['place', 'home'],
    ['title', 'nurse'],
    ['governorateId', 'cairo'],
    ['cityId', '5'],
    ['minPrice', '-1'],
    ['minPrice', ''],
    ['minPrice', '2000'],
    ['maxPrice', '1001'],
    ['maxPrice', '10.5'],
    ['maxPrice', 'cheap'],
    ['minRating', '0'],
    ['minRating', '6'],
    ['minRating', '3.5'],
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

  it('refuses a min price above the max price', async () => {
    const res = await request(app.getHttpServer())
      .get('/api/catalog/doctors')
      .query({ minPrice: 600, maxPrice: 500 })
      .expect(400);

    expect(res.body).toMatchObject({
      errors: [
        {
          field: 'minPrice',
          message: 'Min price cannot be more than max price',
        },
      ],
    });
  });
});

describe('Lists for the dropdowns', () => {
  it('returns the governorates from A to Z', async () => {
    const res = await request(app.getHttpServer())
      .get('/api/catalog/governorates')
      .expect(200);
    expect(res.body).toEqual([
      { id: cairo, name: 'Cairo' },
      { id: giza, name: 'Giza' },
    ]);
  });

  it('returns only the cities of the chosen governorate', async () => {
    const res = await request(app.getHttpServer())
      .get(`/api/catalog/governorates/${cairo}/cities`)
      .expect(200);
    expect(res.body).toEqual([
      { id: maadi, name: 'Maadi' },
      { id: nasrCity, name: 'Nasr City' },
    ]);
  });

  it('answers 400 when the governorate id is not valid', async () => {
    await request(app.getHttpServer())
      .get('/api/catalog/governorates/cairo/cities')
      .expect(400);
  });
});
