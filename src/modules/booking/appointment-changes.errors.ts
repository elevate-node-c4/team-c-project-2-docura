import { HttpStatus } from '@nestjs/common';
import { AppException } from '../../common/errors/app.exception';

/** A patient asking for someone else's appointment gets 404, never 403 (section 3). */
export const appointmentNotFound = () =>
  new AppException(
    HttpStatus.NOT_FOUND,
    'APPOINTMENT_NOT_FOUND',
    'Appointment not found.',
  );

export type UnchangeableReason =
  | 'ALREADY_CANCELLED'
  | 'COMPLETED'
  | 'NO_SHOW'
  | 'NOT_CONFIRMED'
  | 'ALREADY_STARTED';

/** Cancelled, completed, no-show and already-started appointments cannot be cancelled or moved. */
export const appointmentNotChangeable = (reason: UnchangeableReason) =>
  new AppException(
    HttpStatus.CONFLICT,
    `APPOINTMENT_${reason}`,
    'This appointment can no longer be cancelled or rescheduled.',
  );

export const rescheduleWindowClosed = () =>
  new AppException(
    HttpStatus.CONFLICT,
    'RESCHEDULE_WINDOW_CLOSED',
    'Appointments can only be rescheduled 24 hours or more before the visit.',
  );

export const alreadyRescheduled = () =>
  new AppException(
    HttpStatus.CONFLICT,
    'ALREADY_RESCHEDULED',
    'This appointment was already rescheduled once.',
  );

export const rescheduleSlotMismatch = () =>
  new AppException(
    HttpStatus.UNPROCESSABLE_ENTITY,
    'RESCHEDULE_SLOT_MISMATCH',
    'Choose a time with the same doctor and clinic.',
  );

export const rescheduleSameSlot = () =>
  new AppException(
    HttpStatus.CONFLICT,
    'RESCHEDULE_SAME_SLOT',
    'Choose a different time from the current appointment.',
  );
