import { Injectable, NotFoundException } from '@nestjs/common';
import {
  and,
  asc,
  count,
  desc,
  eq,
  exists,
  ilike,
  inArray,
  isNotNull,
  isNull,
  lte,
  min,
  or,
  sql,
} from 'drizzle-orm';
import { type Database, InjectDb } from '../../database/database.module';
import {
  appointments,
  clinics,
  doctorClinics,
  doctorFavorites,
  doctors,
  medicalArticles,
  notifications,
  specialties,
  users,
} from '../../database/schema';
import { CatalogCache } from './catalog-cache.service';
import type { SearchDoctorsDto } from './dto/search-doctors.dto';

const articleCard = {
  id: medicalArticles.id,
  title: medicalArticles.title,
  summary: medicalArticles.summary,
  coverUrl: medicalArticles.coverUrl,
  publishedAt: medicalArticles.publishedAt,
};

const cairoHour = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Africa/Cairo',
  hour: '2-digit',
  hourCycle: 'h23',
});

@Injectable()
export class CatalogService {
  constructor(
    @InjectDb() private readonly db: Database,
    private readonly cache: CatalogCache,
  ) {}

  async home(userId?: string) {
    const sections = await this.cache.read('home', '', async () => {
      const [categories, topDoctors, articles] = await Promise.all([
        this.categories(8),
        this.topDoctors(8),
        this.articles(4),
      ]);
      return { categories, topDoctors, articles };
    });

    const shared = {
      ...sections,
      searchPlaceholder: 'Search by doctor name or specialty',
      askADoctor: {
        title: 'Have a medical question?',
        description:
          'Ask a doctor anonymously for free and get a response within 24 hours.',
      },
    };
    if (!userId)
      return { ...shared, greeting: 'Hello', canViewNotifications: false };

    const [[patient], favoriteIds, [unread], upcoming, recent] =
      await Promise.all([
        this.db
          .select({ name: users.name, avatarUrl: users.avatarUrl })
          .from(users)
          .where(eq(users.id, userId)),
        this.favoriteIds(
          userId,
          sections.topDoctors.map(({ id }) => id),
        ),
        this.db
          .select({ id: notifications.id })
          .from(notifications)
          .where(
            and(eq(notifications.userId, userId), isNull(notifications.readAt)),
          )
          .limit(1),
        this.visit(userId, 'confirmed'),
        this.visit(userId, 'completed'),
      ]);
    const hour = Number(cairoHour.format(new Date()));
    const greeting =
      hour < 12
        ? 'Good morning'
        : hour < 18
          ? 'Good afternoon'
          : 'Good evening';
    return {
      ...shared,
      greeting,
      patient,
      canViewNotifications: true,
      hasUnreadNotifications: Boolean(unread),
      topDoctors: sections.topDoctors.map((doctor) => ({
        ...doctor,
        isFavorite: favoriteIds.has(doctor.id),
      })),
      ...(upcoming && { upcomingAppointment: upcoming }),
      ...(recent && { recentVisit: recent }),
    };
  }

  categories(limit: number, offset = 0) {
    return this.db
      .select({
        id: specialties.id,
        name: specialties.name,
        iconUrl: specialties.iconUrl,
      })
      .from(specialties)
      .orderBy(asc(specialties.name), asc(specialties.id))
      .limit(limit)
      .offset(offset);
  }

  async doctorList(limit: number, offset: number, userId?: string) {
    const cards = await this.topDoctors(limit, offset);
    if (!userId) return cards;
    const favorites = await this.favoriteIds(
      userId,
      cards.map(({ id }) => id),
    );
    return cards.map((doctor) => ({
      ...doctor,
      isFavorite: favorites.has(doctor.id),
    }));
  }

  async articles(limit: number, offset = 0) {
    const articles = await this.db
      .select(articleCard)
      .from(medicalArticles)
      .where(lte(medicalArticles.publishedAt, sql`now()`))
      .orderBy(desc(medicalArticles.publishedAt), asc(medicalArticles.id))
      .limit(limit)
      .offset(offset);
    return articles.map((article) => ({
      ...article,
      publishedAt: article.publishedAt?.toISOString(),
    }));
  }

  async article(id: string) {
    const [article] = await this.db
      .select({ ...articleCard, content: medicalArticles.content })
      .from(medicalArticles)
      .where(
        and(
          eq(medicalArticles.id, id),
          lte(medicalArticles.publishedAt, sql`now()`),
        ),
      );
    if (!article) throw new NotFoundException('Article not found');
    return article;
  }

  async suggestions(input: string) {
    const query = input.trim().toLowerCase().replace(/\s+/g, ' ');
    if (Array.from(query).length < 2) return { specialties: [], doctors: [] };
    return this.cache.read('suggestions', query, async () => {
      const prefix = query.replace(/[!%_]/g, '!$&');
      const term = `%${prefix}%`;
      const specialtyName = sql`lower(${specialties.name})`;
      const doctorName = sql`lower(${doctors.name})`;
      const [matchingSpecialties, matchingDoctors] = await Promise.all([
        this.db
          .select({
            id: specialties.id,
            name: specialties.name,
            type: sql<'Speciality'>`'Speciality'`,
          })
          .from(specialties)
          .where(sql`${specialtyName} like ${term} escape '!'`)
          .orderBy(
            sql`(${specialtyName} = ${query}) desc`,
            sql`strpos(${specialtyName}, ${query})`,
            asc(specialtyName),
            asc(specialties.id),
          )
          .limit(8),
        this.db
          .select({
            id: doctors.id,
            name: doctors.name,
            type: sql<'Doctor'>`'Doctor'`,
          })
          .from(doctors)
          .where(
            and(
              this.visibleDoctor(),
              sql`${doctorName} like ${term} escape '!'`,
            ),
          )
          .orderBy(
            sql`(${doctorName} = ${query}) desc`,
            sql`strpos(${doctorName}, ${query})`,
            asc(doctorName),
            asc(doctors.id),
          )
          .limit(8),
      ]);
      return { specialties: matchingSpecialties, doctors: matchingDoctors };
    });
  }

  async searchDoctors(query: SearchDoctorsDto) {
    const { q, specialtyId, sort, page, limit } = query;

    // 1. The price on the card: the doctor's lowest fee at an active clinic.
    const listings = this.activeClinicListings().as('active_listings');
    const lowestFees = this.db
      .select({
        doctorId: listings.doctorId,
        fee: min(listings.fee).as('fee'),
      })
      .from(listings)
      .groupBy(listings.doctorId)
      .as('lowest_fees');

    // 2. Which doctors to show.
    const conditions = [
      isNotNull(doctors.verifiedAt),
      eq(doctors.active, true),
    ];
    if (specialtyId) {
      conditions.push(eq(doctors.specialtyId, specialtyId));
    }
    const text = q ? `%${escapeSearchText(q)}%` : undefined;
    const matchesText = text
      ? or(ilike(doctors.name, text), ilike(specialties.name, text))
      : undefined;
    const where = and(...conditions, matchesText);

    // 3. The order.
    // Most Recommended: every doctor starts with 10 imaginary reviews of 3 stars,
    // so one 5-star review does not beat a 4.8 rating from 200 patients.
    let order = desc(
      sql`(${doctors.ratingHundredths} * ${doctors.ratingCount} + 300 * 10) / (${doctors.ratingCount} + 10.0)`,
    );
    if (sort === 'price_low_to_high') {
      order = asc(lowestFees.fee);
    }
    if (sort === 'price_high_to_low') {
      order = desc(lowestFees.fee);
    }

    // 4. Read one page. Doctors with the same price or score are ordered by id,
    // so no doctor is repeated or skipped between pages.
    const rows = await this.db
      .select({
        id: doctors.id,
        name: doctors.name,
        photoUrl: doctors.photoUrl,
        specialty: specialties.name,
        specialtyId: specialties.id,
        ratingHundredths: doctors.ratingHundredths,
        ratingCount: doctors.ratingCount,
        feePiastres: lowestFees.fee,
      })
      .from(doctors)
      .innerJoin(specialties, eq(specialties.id, doctors.specialtyId))
      .innerJoin(lowestFees, eq(lowestFees.doctorId, doctors.id))
      .where(where)
      .orderBy(order, asc(doctors.id))
      .limit(limit)
      .offset((page - 1) * limit);

    // 5. Count all matches, for the page numbers.
    const [{ total }] = await this.db
      .select({ total: count() })
      .from(doctors)
      .innerJoin(specialties, eq(specialties.id, doctors.specialtyId))
      .innerJoin(lowestFees, eq(lowestFees.doctorId, doctors.id))
      .where(where);

    // 6. Build the answer. The cards look the same as the Top Doctors cards.
    const cards = rows.map(({ ratingHundredths, feePiastres, ...card }) => ({
      ...card,
      rating: ratingHundredths / 100,
      consultationFee: { amount: Number(feePiastres) / 100, currency: 'EGP' },
    }));

    return {
      code: total > 0 ? 'DOCTORS_FOUND' : 'NO_DOCTORS_FOUND',
      message:
        total > 0
          ? 'Doctors found'
          : 'No results found! Try adjusting your search to find what you are looking for',
      data: {
        doctors: cards,
        pagination: {
          page,
          limit,
          total,
          totalPages: Math.ceil(total / limit),
        },
        // Sent back so the app can keep the search and sort on the screen.
        applied: { q: q ?? null, specialtyId: specialtyId ?? null, sort },
      },
    };
  }

  private activeClinicListings() {
    return this.db
      .select({
        doctorId: doctorClinics.doctorId,
        fee: doctorClinics.feePiastres,
      })
      .from(doctorClinics)
      .innerJoin(clinics, eq(clinics.id, doctorClinics.clinicId))
      .where(and(eq(doctorClinics.active, true), eq(clinics.active, true)));
  }

  private visibleDoctor() {
    const listings = this.activeClinicListings().as('active_listings');
    return and(
      eq(doctors.active, true),
      isNotNull(doctors.verifiedAt),
      exists(
        this.db
          .select({ doctorId: listings.doctorId })
          .from(listings)
          .where(eq(listings.doctorId, doctors.id)),
      ),
    );
  }

  private async topDoctors(limit: number, offset = 0) {
    const listings = this.activeClinicListings().as('active_listings');
    const prices = this.db
      .select({
        doctorId: listings.doctorId,
        minimum: sql<number>`min(${listings.fee})`.as('minimum_fee'),
      })
      .from(listings)
      .groupBy(listings.doctorId)
      .as('doctor_prices');
    const cards = await this.db
      .select({
        id: doctors.id,
        name: doctors.name,
        photoUrl: doctors.photoUrl,
        specialty: specialties.name,
        specialtyId: specialties.id,
        ratingHundredths: doctors.ratingHundredths,
        ratingCount: doctors.ratingCount,
        feePiastres: prices.minimum,
      })
      .from(doctors)
      .innerJoin(prices, eq(prices.doctorId, doctors.id))
      .innerJoin(specialties, eq(specialties.id, doctors.specialtyId))
      .where(and(eq(doctors.active, true), isNotNull(doctors.verifiedAt)))
      .orderBy(
        desc(doctors.ratingHundredths),
        desc(doctors.completedVisitCount),
        desc(doctors.ratingCount),
        asc(doctors.id),
      )
      .limit(limit)
      .offset(offset);
    return cards.map(({ ratingHundredths, feePiastres, ...card }) => ({
      ...card,
      rating: ratingHundredths / 100,
      consultationFee: { amount: feePiastres / 100, currency: 'EGP' },
    }));
  }

  private async favoriteIds(userId: string, doctorIds: string[]) {
    if (!doctorIds.length) return new Set<string>();
    const favorites = await this.db
      .select({ id: doctorFavorites.doctorId })
      .from(doctorFavorites)
      .where(
        and(
          eq(doctorFavorites.userId, userId),
          inArray(doctorFavorites.doctorId, doctorIds),
        ),
      );
    return new Set(favorites.map(({ id }) => id));
  }

  private async visit(userId: string, status: 'confirmed' | 'completed') {
    const upcoming = status === 'confirmed';
    const [visit] = await this.db
      .select({
        id: appointments.id,
        startsAt: appointments.startsAt,
        doctorId: doctors.id,
        doctorName: doctors.name,
        doctorPhotoUrl: doctors.photoUrl,
        clinicId: clinics.id,
        clinicName: clinics.name,
        specialty: specialties.name,
      })
      .from(appointments)
      .innerJoin(doctors, eq(doctors.id, appointments.doctorId))
      .innerJoin(specialties, eq(specialties.id, doctors.specialtyId))
      .innerJoin(
        doctorClinics,
        and(
          eq(doctorClinics.doctorId, appointments.doctorId),
          eq(doctorClinics.clinicId, appointments.clinicId),
        ),
      )
      .innerJoin(clinics, eq(clinics.id, appointments.clinicId))
      .where(
        and(
          eq(appointments.userId, userId),
          eq(appointments.status, status),
          upcoming
            ? sql`${appointments.startsAt} >= now()`
            : sql`${appointments.startsAt} < now()`,
          eq(doctors.active, true),
          isNotNull(doctors.verifiedAt),
          eq(doctorClinics.active, true),
          eq(clinics.active, true),
        ),
      )
      .orderBy(
        upcoming ? asc(appointments.startsAt) : desc(appointments.startsAt),
        asc(appointments.id),
      )
      .limit(1);
    return visit;
  }
}

/** In SQL, % and _ mean "anything". This makes them normal characters. */
function escapeSearchText(text: string): string {
  return text.replace(/[\\%_]/g, '\\$&');
}
