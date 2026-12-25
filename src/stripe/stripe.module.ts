import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Stripe from 'stripe';
import { CardProvider } from '../modules/payment/card-provider';
import { StripeCardProvider } from './stripe-card-provider';
import { STRIPE } from './stripe.constants';

/**
 * Everything that talks to Stripe. Other modules import this one and ask for
 * CardProvider, so they never use the Stripe client themselves.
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
        return key ? new Stripe(key) : null;
      },
    },
    { provide: CardProvider, useClass: StripeCardProvider },
  ],
  exports: [CardProvider],
})
export class StripeModule {}
