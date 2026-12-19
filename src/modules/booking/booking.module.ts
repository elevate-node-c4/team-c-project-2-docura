import { Module } from '@nestjs/common';
import { CatalogModule } from '../catalog/catalog.module';
import {
  DoctorProfileController,
  SlotHoldsController,
} from './booking.controller';
import { DoctorProfileService } from './doctor-profile.service';
import { SlotHoldsService } from './slot-holds.service';

@Module({
  imports: [CatalogModule],
  controllers: [DoctorProfileController, SlotHoldsController],
  providers: [DoctorProfileService, SlotHoldsService],
  exports: [SlotHoldsService],
})
export class BookingModule {}
