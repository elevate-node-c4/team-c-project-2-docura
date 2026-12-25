import { HttpStatus } from '@nestjs/common';
import { AppException } from '../../common/errors/app.exception';

export const unavailable = () =>
  new AppException(
    HttpStatus.CONFLICT,
    'SLOT_UNAVAILABLE',
    'This slot is no longer available. Choose another time.',
  );
export const holdNotFound = () =>
  new AppException(
    HttpStatus.NOT_FOUND,
    'HOLD_NOT_FOUND',
    'Reservation not found.',
  );
export const holdExpired = () =>
  new AppException(
    HttpStatus.CONFLICT,
    'HOLD_EXPIRED',
    'Your reservation has ended. Choose a slot again.',
  );
export const priceChanged = (feePiastres: number) =>
  new AppException(
    HttpStatus.CONFLICT,
    'SLOT_PRICE_CHANGED',
    'The consultation fee changed. Confirm the new fee.',
    { details: { feePiastres, currency: 'EGP' } },
  );
