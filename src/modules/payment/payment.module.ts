import { Module } from '@nestjs/common';
import { StripeModule } from '../../stripe/stripe.module';
import { BookingModule } from '../booking/booking.module';
import { CheckoutController } from './checkout.controller';
import { CheckoutService } from './checkout.service';
import { PaymentMethodsController } from './payment-methods.controller';
import { PaymentMethodsService } from './payment-methods.service';
import { PaymentReconciler } from './payment-reconciler.service';

@Module({
  imports: [BookingModule, StripeModule],
  controllers: [PaymentMethodsController, CheckoutController],
  providers: [PaymentMethodsService, CheckoutService, PaymentReconciler],
  exports: [PaymentMethodsService],
})
export class PaymentModule {}
