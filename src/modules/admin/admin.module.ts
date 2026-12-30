import { Module } from '@nestjs/common';
import { BookingModule } from '../booking/booking.module';
import { PrescriptionModule } from '../prescription/prescription.module';
import { AdminAppointmentsController } from './admin-appointments.controller';

@Module({
  imports: [BookingModule, PrescriptionModule],
  controllers: [AdminAppointmentsController],
})
export class AdminModule {}
