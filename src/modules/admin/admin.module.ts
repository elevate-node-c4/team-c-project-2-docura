import { Module } from '@nestjs/common';
import { AskDoctorModule } from '../assistant/ask-doctor/ask-doctor.module';
import { BookingModule } from '../booking/booking.module';
import { PrescriptionModule } from '../prescription/prescription.module';
import { AdminAppointmentsController } from './admin-appointments.controller';
import { AdminQuestionsController } from './admin-questions.controller';

@Module({
  imports: [BookingModule, PrescriptionModule, AskDoctorModule],
  controllers: [AdminAppointmentsController, AdminQuestionsController],
})
export class AdminModule {}
