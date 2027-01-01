import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Stripe from 'stripe';
import {
  PaymentProvider,
  type ProviderPayment,
} from '../modules/payment/payment-provider';
import { PaymentErrors } from '../modules/payment/payment.errors';
import { STRIPE } from './stripe.constants';

/** Takes money with Stripe. Stripe calls one payment a "PaymentIntent" ("pi_..."). */
@Injectable()
export class StripePaymentProvider extends PaymentProvider {
  private readonly logger = new Logger(StripePaymentProvider.name);

  constructor(
    @Inject(STRIPE) private readonly client: Stripe | null,
    private readonly config: ConfigService,
  ) {
    super();
  }

  async createPayment(payment: {
    paymentId: string;
    amountPiastres: number;
    cardRef: string;
    customerRef?: string;
  }): Promise<string | null> {
    const stripe = this.stripe();
    try {
      const intent = await stripe.paymentIntents.create(
        {
          amount: payment.amountPiastres, // Stripe also counts in piasters
          currency: 'egp',
          customer: payment.customerRef,
          payment_method: payment.cardRef,
          allowed_payment_method_types: ['card'],
          metadata: { docuraPaymentId: payment.paymentId },
        },
        // The same key again gives back the same payment, never a second one.
        { idempotencyKey: `docura-payment-${payment.paymentId}` },
      );
      return intent.id;
    } catch (error) {
      if (
        error instanceof Stripe.errors.StripeCardError ||
        error instanceof Stripe.errors.StripeInvalidRequestError
      ) {
        // A wrong card id, another customer's card, or an amount that is too small.
        this.logger.warn(`Stripe refused a payment: ${error.code}`);
        return null;
      }
      throw this.unavailable(error);
    }
  }

  async confirmPayment(ref: string): Promise<ProviderPayment> {
    const stripe = this.stripe();
    try {
      const intent = await stripe.paymentIntents.confirm(
        ref,
        {
          use_stripe_sdk: true, // the app shows the bank's screen with the Stripe SDK
          expand: ['payment_method'],
        },
        { idempotencyKey: `docura-confirm-${ref}` },
      );
      return toPayment(intent);
    } catch (error) {
      if (error instanceof Stripe.errors.StripeCardError) {
        const declineCode = error.decline_code ?? error.code;
        return { status: 'not_paid', declineCode };
      }
      throw this.unavailable(error);
    }
  }

  async getPayment(ref: string): Promise<ProviderPayment> {
    const stripe = this.stripe();
    try {
      const intent = await stripe.paymentIntents.retrieve(ref, {
        expand: ['payment_method'],
      });
      return toPayment(intent);
    } catch (error) {
      throw this.unavailable(error);
    }
  }

  async cancelPayment(ref: string): Promise<ProviderPayment> {
    const stripe = this.stripe();
    try {
      return toPayment(await stripe.paymentIntents.cancel(ref));
    } catch (error) {
      // It can't be cancelled: it was already paid or already cancelled. See which.
      if (error instanceof Stripe.errors.StripeInvalidRequestError) {
        return this.getPayment(ref);
      }
      throw this.unavailable(error);
    }
  }

  async refundPayment(ref: string, paymentId: string): Promise<void> {
    const stripe = this.stripe();
    try {
      await stripe.refunds.create(
        { payment_intent: ref },
        { idempotencyKey: `docura-refund-${paymentId}` },
      );
    } catch (error) {
      const alreadyDone =
        error instanceof Stripe.errors.StripeInvalidRequestError &&
        error.code === 'charge_already_refunded';
      if (!alreadyDone) throw this.unavailable(error);
    }
  }

  readWebhook(body: Buffer, signature: string): string | null {
    const secret = this.config.get<string>('STRIPE_WEBHOOK_SECRET');
    if (!secret) throw PaymentErrors.notConfigured();

    let event: Stripe.Event;
    try {
      event = this.stripe().webhooks.constructEvent(body, signature, secret);
    } catch (error) {
      if (error instanceof Stripe.errors.StripeSignatureVerificationError) {
        throw PaymentErrors.invalidWebhook();
      }
      throw error;
    }
    const about = event.data.object;
    return about.object === 'payment_intent' ? about.id : null;
  }

  private stripe(): Stripe {
    if (!this.client) throw PaymentErrors.notConfigured();
    return this.client;
  }

  /** Stripe is down, or our key is wrong. Logs only the type and code, never the key. */
  private unavailable(error: unknown): unknown {
    if (!(error instanceof Stripe.errors.StripeError)) return error;
    this.logger.error(
      `Stripe request failed: ${error.type} ${error.code ?? ''}`,
    );
    return PaymentErrors.providerUnavailable();
  }
}

function toPayment(intent: Stripe.PaymentIntent): ProviderPayment {
  switch (intent.status) {
    case 'succeeded':
      return { status: 'paid', card: cardOf(intent) };
    case 'requires_action':
      return {
        status: 'action_required',
        clientSecret: intent.client_secret ?? undefined,
      };
    case 'canceled':
    case 'requires_payment_method': // declined, or the bank's check failed
      return {
        status: 'not_paid',
        declineCode:
          intent.last_payment_error?.decline_code ??
          intent.last_payment_error?.code,
      };
    default:
      return { status: 'processing' };
  }
}

function cardOf(intent: Stripe.PaymentIntent) {
  const method = intent.payment_method;
  if (!method || typeof method === 'string' || !method.card) return undefined;
  return { brand: method.card.brand, last4: method.card.last4 };
}
