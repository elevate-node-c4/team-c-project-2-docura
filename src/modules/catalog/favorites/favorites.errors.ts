import { HttpStatus } from '@nestjs/common';
import { AppException } from '../../../common/errors/app.exception';

export const FavoritesErrors = {
  
  doctorNotFound: () =>
    new AppException(
      HttpStatus.NOT_FOUND,
      'DOCTOR_NOT_FOUND',
      'Doctor not found.',
    ),
};