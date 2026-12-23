import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Stripe from 'stripe';
import { CardProvider } from '../modules/payment/card-provider';
import { PaymentProvider } from '../modules/payment/payment-provider';
import { StripeCardProvider } from './stripe-card-provider';
import { StripePaymentProvider } from './stripe-payment-provider';
import { STRIPE } from './stripe.constants';

/**
 * Everything that talks to Stripe. Other modules import this one and ask for
 * CardProvider or PaymentProvider, so they never use the Stripe client themselves.
 */
@Module({
  providers: [
    {
      // Without a key the app still starts; card requests answer 503
      // PAYMENTS_NOT_CONFIGURED, so teammates without a Stripe account can work.
      provide: STRIPE,
      inject: [ConfigService],
      useFactory: (config: ConfigService) => {
        const key = config.get<string>('STRIPE_SECRET_KEY');
        // A patient is waiting: don't let one request take longer than 20 seconds.
        return key ? new Stripe(key, { timeout: 20_000 }) : null;
      },
    },
    { provide: CardProvider, useClass: StripeCardProvider },
    { provide: PaymentProvider, useClass: StripePaymentProvider },
  ],
  exports: [CardProvider, PaymentProvider],
})
export class StripeModule {}
