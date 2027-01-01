import { HttpStatus } from '@nestjs/common';
import { AppException } from '../../../common/errors/app.exception';

export const AskDoctorErrors = {
  /** Also the answer for another patient's question, so nobody learns that it exists. */
  notFound: () =>
    new AppException(
      HttpStatus.NOT_FOUND,
      'QUESTION_NOT_FOUND',
      'We could not find this question.',
    ),

  specialtyNotFound: () =>
    new AppException(
      HttpStatus.BAD_REQUEST,
      'SPECIALTY_NOT_FOUND',
      'Please choose a speciality from the list',
      { field: 'specialtyId' },
    ),

  alreadyAnswered: () =>
    new AppException(
      HttpStatus.CONFLICT,
      'QUESTION_ALREADY_ANSWERED',
      'This question is not waiting for an answer anymore.',
    ),
};
