import { HttpStatus } from '@nestjs/common';
import { AppException } from '../../common/errors/app.exception';

export const notificationsErrors = {
  invalidCursor: () =>
    new AppException(
      HttpStatus.BAD_REQUEST,
      'INVALID_CURSOR',
      'The page marker is not valid. Reload the notifications.',
      { field: 'cursor' },
    ),
};
