
import { Injectable } from '@nestjs/common';
import { and, eq, inArray } from 'drizzle-orm';
import { type Database, InjectDb } from '../../../database/database.module';
import { doctorFavorites, doctors } from '../../../database/schema';

export interface DoctorRef {
  id: string;
  name: string;
  bookable: boolean;
}

@Injectable()
export class FavoritesRepository {
  constructor(@InjectDb() private readonly db: Database) {}

  async findDoctor(doctorId: string): Promise<DoctorRef | undefined> {
    const [doctor] = await this.db
      .select({
        id: doctors.id,
        name: doctors.name,
        verifiedAt: doctors.verifiedAt,
        active: doctors.active,
      })
      .from(doctors)
      .where(eq(doctors.id, doctorId))
      .limit(1);

    return (
      doctor && {
        id: doctor.id,
        name: doctor.name,
        bookable: doctor.verifiedAt !== null && doctor.active,
      }
    );
  }

  async add(userId: string, doctorId: string): Promise<Date | null> {
    const [row] = await this.db
      .insert(doctorFavorites)
      .values({ userId, doctorId })
      .onConflictDoNothing()
      .returning({ createdAt: doctorFavorites.createdAt });

    return row?.createdAt ?? null;
  }

  async remove(userId: string, doctorId: string): Promise<void> {
    await this.db
      .delete(doctorFavorites)
      .where(
        and(
          eq(doctorFavorites.userId, userId),
          eq(doctorFavorites.doctorId, doctorId),
        ),
      );
  }

  async favoritedAmong(
    userId: string,
    doctorIds: string[],
  ): Promise<Set<string>> {
    if (doctorIds.length === 0) {
      return new Set();
    }

    const rows = await this.db
      .select({ doctorId: doctorFavorites.doctorId })
      .from(doctorFavorites)
      .where(
        and(
          eq(doctorFavorites.userId, userId),
          inArray(doctorFavorites.doctorId, doctorIds),
        ),
      );

    return new Set(rows.map((row) => row.doctorId));
  }
}
