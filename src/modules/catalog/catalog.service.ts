import { Injectable, NotFoundException } from '@nestjs/common';
import {
  and,
  asc,
  desc,
  eq,
  exists,
  inArray,
  isNotNull,
  isNull,
  lte,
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
