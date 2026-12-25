import { Module } from '@nestjs/common';
import { AppointmentChangesController } from './appointment-changes.controller';
import { AppointmentChangesService } from './appointment-changes.service';

/** BOOK-6 (cancel + 24-hour refund policy) and BOOK-7 (reschedule). */
@Module({
  controllers: [AppointmentChangesController],
  providers: [AppointmentChangesService],
})
export class AppointmentChangesModule {}
