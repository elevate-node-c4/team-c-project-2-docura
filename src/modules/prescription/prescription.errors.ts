import { HttpStatus } from '@nestjs/common';
import { AppException } from '../../common/errors/app.exception';

export const PrescriptionErrors = {
  /** Also the answer for another patient, so nobody learns that the file exists. */
  notFound: () =>
    new AppException(
      HttpStatus.NOT_FOUND,
      'PRESCRIPTION_NOT_FOUND',
      'There is no prescription for this appointment.',
    ),

  linkExpired: () =>
    new AppException(
      HttpStatus.GONE,
      'DOWNLOAD_LINK_EXPIRED',
      'This download link has expired. Tap Download again.',
    ),

  fileRequired: () =>
    new AppException(
      HttpStatus.BAD_REQUEST,
      'PRESCRIPTION_FILE_REQUIRED',
      'Send the prescription in the "file" field.',
      { field: 'file' },
    ),

  fileNotAccepted: (message: string) =>
    new AppException(
      HttpStatus.UNPROCESSABLE_ENTITY,
      'PRESCRIPTION_FILE_NOT_ACCEPTED',
      message,
      { field: 'file' },
    ),

  appointmentNotCompleted: () =>
    new AppException(
      HttpStatus.CONFLICT,
      'APPOINTMENT_NOT_COMPLETED',
      'Only a completed appointment can have a prescription.',
    ),

  alreadyIssued: () =>
    new AppException(
      HttpStatus.CONFLICT,
      'PRESCRIPTION_ALREADY_ISSUED',
      'This appointment already has a prescription.',
    ),
};
