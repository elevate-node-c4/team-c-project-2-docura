import {
  Controller,
  Get,
  Header,
  Param,
  ParseUUIDPipe,
  Query,
  Req,
} from '@nestjs/common';
import { ZodValidationPipe } from '../../common/pipes/zod.pipe';
import type { AuthRequest } from '../auth/auth.guards';
import { patientId } from '../auth/patient-id';
import { type MyBookingsDto, myBookingsSchema } from './my-bookings.dto';
import { MyBookingsService } from './my-bookings.service';

/** The Booking tab (BOOK-5). A guest gets 401, and an unverified account gets 403. */
@Controller('api/appointments')
export class MyBookingsController {
  constructor(private readonly bookings: MyBookingsService) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  list(
    @Req() request: AuthRequest,
    @Query(new ZodValidationPipe(myBookingsSchema)) query: MyBookingsDto,
  ) {
    return this.bookings.list(patientId(request), query);
  }

  @Get(':appointmentId')
  @Header('Cache-Control', 'no-store')
  one(
    @Req() request: AuthRequest,
    @Param('appointmentId', ParseUUIDPipe) appointmentId: string,
  ) {
    return this.bookings.one(patientId(request), appointmentId);
  }
}
