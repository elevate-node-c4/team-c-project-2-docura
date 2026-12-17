import { HttpStatus } from '@nestjs/common';
import { AppException } from '../../common/errors/app.exception';

export const CatalogErrors = {
  cityNotInGovernorate: () =>
    new AppException(
      HttpStatus.BAD_REQUEST,
      'CITY_NOT_IN_GOVERNORATE',
      'This city does not belong to the chosen governorate',
      { field: 'cityId' },
    ),
};
