import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
} from '@nestjs/common';
import { z } from 'zod';
import { ZodValidationPipe } from '../../common/pipes/zod.pipe';
import { AuthErrors } from '../auth/auth.errors';
import type { AuthRequest } from '../auth/auth.guards';
import { AppointmentChangesService } from './appointment-changes.service';

const rescheduleBody = z.strictObject({ slotId: z.uuid() });

/**
 * No @GuestAllowed(): the global guard's default applies, so a guest gets 401 and an
 * unverified account gets 403. Another patient's appointment answers 404.
 */
@Controller('api/appointments/:appointmentId')
export class AppointmentChangesController {
  constructor(private readonly changes: AppointmentChangesService) {}

  @Get('cancellation-preview')
  @Header('Cache-Control', 'no-store')
  preview(
    @Req() request: AuthRequest,
    @Param('appointmentId', ParseUUIDPipe) appointmentId: string,
  ) {
    return this.changes.previewCancellation(patientId(request), appointmentId);
  }

  @Post('cancel')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  cancel(
    @Req() request: AuthRequest,
    @Param('appointmentId', ParseUUIDPipe) appointmentId: string,
  ) {
    return this.changes.cancel(patientId(request), appointmentId);
  }

  @Post('reschedule')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  reschedule(
    @Req() request: AuthRequest,
    @Param('appointmentId', ParseUUIDPipe) appointmentId: string,
    @Body(new ZodValidationPipe(rescheduleBody))
    body: z.output<typeof rescheduleBody>,
  ) {
    return this.changes.reschedule(
      patientId(request),
      appointmentId,
      body.slotId,
    );
  }
}

function patientId(request: AuthRequest): string {
  if (!request.user) throw AuthErrors.unauthenticated();
  if (!request.user.emailVerified) throw AuthErrors.emailNotVerified();
  return request.user.userId;
}
