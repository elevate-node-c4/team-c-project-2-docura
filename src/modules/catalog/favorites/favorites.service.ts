import { Injectable } from '@nestjs/common';
import { createEvent, EventBus } from '../../../common/events/event-bus';
import { FavoritesErrors } from './favorites.errors';
import { FavoriteEventNames } from './favorites.events';
import { FavoritesRepository } from './favorites.repository';

@Injectable()
export class FavoritesService {
  constructor(
    private readonly repo: FavoritesRepository,
    private readonly events: EventBus,
  ) {}

  async favorite(userId: string, doctorId: string) {
    const doctor = await this.repo.findDoctor(doctorId);
    if (!doctor?.bookable) throw FavoritesErrors.doctorNotFound();

    const favoritedAt = await this.repo.add(userId, doctorId);

    if (favoritedAt) {
      this.events.publish(
        createEvent(FavoriteEventNames.doctorFavorited, {
          userId,
          doctorId,
          doctorName: doctor.name,
          favoritedAt: favoritedAt.toISOString(),
        }),
      );
    }

    return {
      code: 'DOCTOR_FAVORITED',
      message: 'Doctor added to favorites',
      data: { doctorId, favorited: true },
    };
  }

  async unfavorite(userId: string, doctorId: string) {
    if (!(await this.repo.findDoctor(doctorId))) {
      throw FavoritesErrors.doctorNotFound();
    }

    await this.repo.remove(userId, doctorId);

    return {
      code: 'DOCTOR_UNFAVORITED',
      message: 'Doctor removed from favorites',
      data: { doctorId, favorited: false },
    };
  }

  async favoritedDoctorIds(
    userId: string | undefined,
    doctorIds: string[],
  ): Promise<Set<string>> {
    if (!userId || doctorIds.length === 0) return new Set();

    return this.repo.favoritedAmong(userId, doctorIds);
  }
}