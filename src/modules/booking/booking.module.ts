import { Module } from '@nestjs/common';
import { CatalogModule } from '../catalog/catalog.module';
import { AppointmentLifecycleService } from './appointment-lifecycle.service';
import { AppointmentsService } from './appointments.service';
import {
  DoctorProfileController,
  SlotHoldsController,
} from './booking.controller';
import { DoctorProfileService } from './doctor-profile.service';
import { MyBookingsController } from './my-bookings.controller';
import { MyBookingsService } from './my-bookings.service';
import { RemindersService } from './reminders.service';
import { SlotHoldsService } from './slot-holds.service';

@Module({
  imports: [CatalogModule],
  controllers: [
    DoctorProfileController,
    SlotHoldsController,
    MyBookingsController,
  ],
  providers: [
    DoctorProfileService,
    SlotHoldsService,
    AppointmentsService,
    RemindersService,
    MyBookingsService,
    AppointmentLifecycleService,
  ],
  exports: [SlotHoldsService, AppointmentsService, AppointmentLifecycleService],
})
export class BookingModule {}
