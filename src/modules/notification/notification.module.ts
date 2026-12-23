import { Module } from '@nestjs/common';
import { MailModule } from '../../mail/mail.module';
import { BookingModule } from '../booking/booking.module';
import { BookingEmailConsumer } from './booking-email.consumer';
import { NotificationsConsumer } from './notifications.consumer';

@Module({
  imports: [BookingModule, MailModule],
  providers: [NotificationsConsumer, BookingEmailConsumer],
})
export class NotificationModule {}
