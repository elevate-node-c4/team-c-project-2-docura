import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Stripe from 'stripe';
import { BookingModule } from '../booking/booking.module';
import { CardProvider } from './card-provider';
import { PaymentMethodsController } from './payment-methods.controller';
import { PaymentMethodsService } from './payment-methods.service';
import { STRIPE, StripeCardProvider } from './stripe-card-provider';

@Module({
  imports: [BookingModule],
  controllers: [PaymentMethodsController],
  providers: [
    PaymentMethodsService,
    {
      // Without a key the app still starts; card requests answer 503
      // PAYMENTS_NOT_CONFIGURED, so teammates without a Stripe account can work.
      provide: STRIPE,
      inject: [ConfigService],
      useFactory: (config: ConfigService) => {
        const key = config.get<string>('STRIPE_SECRET_KEY');
        return key ? new Stripe(key) : null;
      },
    },
    { provide: CardProvider, useClass: StripeCardProvider },
  ],
  exports: [PaymentMethodsService],
})
export class PaymentModule {}
