import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import { z } from 'zod';
import { ZodValidationPipe } from '../../common/pipes/zod.pipe';
import { AuthErrors } from '../auth/auth.errors';
import { type AuthRequest, GuestAllowed } from '../auth/auth.guards';
import { DoctorProfileService } from './doctor-profile.service';
import { SlotHoldsService } from './slot-holds.service';

const scheduleQuery = z.strictObject({ date: z.iso.date().optional() });
const reserveBody = z.strictObject({
  slotId: z.uuid(),
  expectedFeePiastres: z.number().int().min(0).max(2147483647),
});

@Controller('api/doctors')
export class DoctorProfileController {
  constructor(private readonly doctors: DoctorProfileService) {}

  @Get(':doctorId')
  @GuestAllowed()
  @Header('Cache-Control', 'no-store')
  profile(
    @Param('doctorId', ParseUUIDPipe) doctorId: string,
    @Req() request: AuthRequest,
  ) {
    return this.doctors.profile(
      doctorId,
      request.user?.emailVerified ? request.user.userId : undefined,
    );
  }

  @Get(':doctorId/clinics/:clinicId/availability')
  @GuestAllowed()
  @Header('Cache-Control', 'no-store')
  availability(
    @Param('doctorId', ParseUUIDPipe) doctorId: string,
    @Param('clinicId', ParseUUIDPipe) clinicId: string,
    @Query(new ZodValidationPipe(scheduleQuery))
    query: z.output<typeof scheduleQuery>,
  ) {
    return this.doctors.schedule(doctorId, clinicId, query.date);
  }
}

@Controller('api/booking/holds')
export class SlotHoldsController {
  constructor(private readonly holds: SlotHoldsService) {}

  @Post()
  @Header('Cache-Control', 'no-store')
  reserve(
    @Req() request: AuthRequest,
    @Body(new ZodValidationPipe(reserveBody))
    body: z.output<typeof reserveBody>,
  ) {
    return this.holds.reserve(
      patientId(request),
      body.slotId,
      body.expectedFeePiastres,
    );
  }

  @Get(':holdId')
  @Header('Cache-Control', 'no-store')
  read(
    @Req() request: AuthRequest,
    @Param('holdId', ParseUUIDPipe) holdId: string,
  ) {
    return this.holds.read(patientId(request), holdId);
  }

  @Delete(':holdId')
  @HttpCode(204)
  release(
    @Req() request: AuthRequest,
    @Param('holdId', ParseUUIDPipe) holdId: string,
  ) {
    return this.holds.release(patientId(request), holdId);
  }
}

function patientId(request: AuthRequest) {
  if (!request.user) throw AuthErrors.unauthenticated();
  if (!request.user.emailVerified) throw AuthErrors.emailNotVerified();
  return request.user.userId;
}
