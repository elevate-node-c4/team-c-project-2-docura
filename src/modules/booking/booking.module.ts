import { Module } from '@nestjs/common';
import { CatalogModule } from '../catalog/catalog.module';
import { AppointmentsService } from './appointments.service';
import {
  DoctorProfileController,
  SlotHoldsController,
} from './booking.controller';
import { DoctorProfileService } from './doctor-profile.service';
import { RemindersService } from './reminders.service';
import { SlotHoldsService } from './slot-holds.service';

@Module({
  imports: [CatalogModule],
  controllers: [DoctorProfileController, SlotHoldsController],
  providers: [
    DoctorProfileService,
    SlotHoldsService,
    AppointmentsService,
    RemindersService,
  ],
  exports: [SlotHoldsService, AppointmentsService],
})
export class BookingModule {}
