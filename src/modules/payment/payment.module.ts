import { Module } from '@nestjs/common';
import { StripeModule } from '../../stripe/stripe.module';
import { BookingModule } from '../booking/booking.module';
import { PaymentMethodsController } from './payment-methods.controller';
import { PaymentMethodsService } from './payment-methods.service';

@Module({
  imports: [BookingModule, StripeModule],
  controllers: [PaymentMethodsController],
  providers: [PaymentMethodsService],
  exports: [PaymentMethodsService],
})
export class PaymentModule {}
