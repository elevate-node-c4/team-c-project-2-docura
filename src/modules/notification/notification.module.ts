import { Module } from '@nestjs/common';
import { MailModule } from '../../mail/mail.module';
import { BookingModule } from '../booking/booking.module';
import { BookingEmailConsumer } from './booking-email.consumer';
import { EngagementNotificationsConsumer } from './engagement-notifications.consumer';
import { NotificationsConsumer } from './notifications.consumer';
import { NotificationsController } from './notifications.controller';
import { NotificationsService } from './notifications.service';

@Module({
  imports: [BookingModule, MailModule],
  controllers: [NotificationsController],
  providers: [
    NotificationsConsumer,
    EngagementNotificationsConsumer,
    BookingEmailConsumer,
    NotificationsService,
  ],
})
export class NotificationModule {}
