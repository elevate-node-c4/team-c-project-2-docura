import { Inject, Injectable, Logger } from '@nestjs/common';
import Stripe from 'stripe';
import {
  type CardChanges,
  CardProvider,
  type ProviderCard,
} from './card-provider';
import { PaymentErrors } from './payment.errors';

/** The Stripe client, or null when STRIPE_SECRET_KEY is not set (see payment.module.ts). */
export const STRIPE = Symbol('STRIPE');

@Injectable()
export class StripeCardProvider extends CardProvider {
  private readonly logger = new Logger(StripeCardProvider.name);

  constructor(@Inject(STRIPE) private readonly client: Stripe | null) {
    super();
  }

  async createCustomer(userId: string): Promise<string> {
    const customer = await this.call((stripe) =>
      stripe.customers.create(
        // Only our user id: Stripe doesn't need a name or email to keep cards.
        { metadata: { docuraUserId: userId } },
        // Sending the same key twice gives back the same customer, so two
        // requests at the same moment still make only one.
        { idempotencyKey: `docura-customer-${userId}` },
      ),
    );
    return customer.id;
  }

  async attachCard(
    token: string,
    customerRef: string,
    holderName: string,
  ): Promise<ProviderCard> {
    const method = await this.call((stripe) =>
      stripe.paymentMethods.attach(token, { customer: customerRef }),
    );
    if (!method.card) {
      // Not a card (for example a bank account): take it off again.
      await this.detachCard(method.id);
      throw PaymentErrors.cardNotAccepted();
    }

    await this.call((stripe) =>
      stripe.paymentMethods.update(method.id, {
        billing_details: { name: holderName },
      }),
    );

    return {
      ref: method.id,
      brand: method.card.brand,
      last4: method.card.last4,
      expiryMonth: method.card.exp_month,
      expiryYear: method.card.exp_year,
    };
  }

  async updateCard(ref: string, changes: CardChanges): Promise<void> {
    const params: Stripe.PaymentMethodUpdateParams = {};
    if (changes.holderName) {
      params.billing_details = { name: changes.holderName };
    }
    if (changes.expiryMonth && changes.expiryYear) {
      params.card = {
        exp_month: changes.expiryMonth,
        exp_year: changes.expiryYear,
      };
    }

    const field = params.card ? 'expiry' : 'holderName';
    await this.call(
      (stripe) => stripe.paymentMethods.update(ref, params),
      field,
    );
  }

  async detachCard(ref: string): Promise<void> {
    await this.call((stripe) => stripe.paymentMethods.detach(ref));
  }

  /** Sends one request to Stripe and turns Stripe's errors into ours. */
  private async call<T>(
    request: (stripe: Stripe) => Promise<T>,
    field = 'paymentMethodId',
  ): Promise<T> {
    if (!this.client) throw PaymentErrors.notConfigured();

    try {
      return await request(this.client);
    } catch (error) {
      // Stripe refused the card: a wrong id, a declined card, or a card that
      // belongs to another customer.
      if (
        error instanceof Stripe.errors.StripeCardError ||
        error instanceof Stripe.errors.StripeInvalidRequestError
      ) {
        throw PaymentErrors.cardNotAccepted(field);
      }
      // Stripe is down, or our key is wrong. Log only the error type and code:
      // never card details or the key.
      if (error instanceof Stripe.errors.StripeError) {
        this.logger.error(
          `Stripe request failed: ${error.type} ${error.code ?? ''}`,
        );
        throw PaymentErrors.providerUnavailable();
      }
      throw error;
    }
  }
}
