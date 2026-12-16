import type { DomainEvent } from '../../../common/events/event-bus';

export const FavoriteEventNames = {
  doctorFavorited: 'doctor.favorited',
} as const;


export type DoctorFavoritedEvent = DomainEvent<
  typeof FavoriteEventNames.doctorFavorited,
  {
    userId: string;
    doctorId: string;
    doctorName: string;
    favoritedAt: string;
  }
>;