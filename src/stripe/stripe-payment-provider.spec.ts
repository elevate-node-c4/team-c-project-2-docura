import { Logger } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import Stripe from 'stripe';
import { StripePaymentProvider } from './stripe-payment-provider';

const WEBHOOK_SECRET = 'whsec_test_only';

// A pretend Stripe client: each test decides what Stripe answers.
function fakeStripe() {
  return {
    paymentIntents: {
      create: jest.fn().mockResolvedValue({ id: 'pi_1' }),
      confirm: jest.fn(),
      retrieve: jest.fn(),
      cancel: jest.fn(),
    },
    refunds: { create: jest.fn().mockResolvedValue({}) },
    // The real signature check: it needs no internet.
    webhooks: new Stripe('sk_test_not_a_real_key').webhooks,
  };
}

function providerWith(
  client: ReturnType<typeof fakeStripe> | null,
  webhookSecret: string | undefined = WEBHOOK_SECRET,
) {
  const config = { get: () => webhookSecret } as unknown as ConfigService;
  return new StripePaymentProvider(client as unknown as Stripe | null, config);
}

const { StripeCardError, StripeInvalidRequestError, StripeConnectionError } =
  Stripe.errors;
const cardError = new StripeCardError({
  type: 'card_error',
  message: 'Your card was declined.',
  code: 'card_declined',
  decline_code: 'insufficient_funds',
} as never);
const invalidRequest = (code: string) =>
  new StripeInvalidRequestError({
    type: 'invalid_request_error',
    message: 'No.',
    code,
  } as never);
const noConnection = new StripeConnectionError({
  type: 'api_error',
  message: 'No internet',
} as never);

const payment = {
  paymentId: 'payment-1',
  amountPiastres: 30000,
  cardRef: 'pm_1',
  customerRef: 'cus_1',
};

describe('StripePaymentProvider', () => {
  let client: ReturnType<typeof fakeStripe>;
  beforeEach(() => {
    client = fakeStripe();
    for (const level of ['warn', 'error'] as const) {
      jest.spyOn(Logger.prototype, level).mockImplementation();
    }
  });
  afterEach(() => jest.restoreAllMocks());

  describe('createPayment', () => {
    it('asks for the exact amount in EGP, with cards only, safe to send twice', async () => {
      await expect(providerWith(client).createPayment(payment)).resolves.toBe(
        'pi_1',
      );
      expect(client.paymentIntents.create).toHaveBeenCalledWith(
        {
          amount: 30000,
          currency: 'egp',
          customer: 'cus_1',
          payment_method: 'pm_1',
          allowed_payment_method_types: ['card'],
          metadata: { docuraPaymentId: 'payment-1' },
        },
        { idempotencyKey: 'docura-payment-payment-1' },
      );
    });

    it('returns null when Stripe refuses the card', async () => {
      client.paymentIntents.create.mockRejectedValue(
        invalidRequest('resource_missing'),
      );
      await expect(
        providerWith(client).createPayment(payment),
      ).resolves.toBeNull();
    });

    it('answers 503 when Stripe is down, or when there is no key', async () => {
      client.paymentIntents.create.mockRejectedValue(noConnection);
      await expect(
        providerWith(client).createPayment(payment),
      ).rejects.toMatchObject({
        response: { code: 'PAYMENT_PROVIDER_UNAVAILABLE' },
      });
      await expect(
        providerWith(null).createPayment(payment),
      ).rejects.toMatchObject({
        response: { code: 'PAYMENTS_NOT_CONFIGURED' },
      });
    });
  });

  describe('confirmPayment', () => {
    it('takes the money and returns the brand and last 4 digits', async () => {
      client.paymentIntents.confirm.mockResolvedValue({
        status: 'succeeded',
        payment_method: { card: { brand: 'visa', last4: '4242', exp_year: 1 } },
      });
      await expect(
        providerWith(client).confirmPayment('pi_1'),
      ).resolves.toEqual({
        status: 'paid',
        card: { brand: 'visa', last4: '4242' },
      });
      expect(client.paymentIntents.confirm).toHaveBeenCalledWith(
        'pi_1',
        { use_stripe_sdk: true, expand: ['payment_method'] },
        { idempotencyKey: 'docura-confirm-pi_1' },
      );
    });

    it('says not_paid for a declined card', async () => {
      client.paymentIntents.confirm.mockRejectedValue(cardError);
      await expect(
        providerWith(client).confirmPayment('pi_1'),
      ).resolves.toEqual({
        status: 'not_paid',
        declineCode: 'insufficient_funds',
      });
    });

    it('throws when the connection is lost: the card may have been charged', async () => {
      client.paymentIntents.confirm.mockRejectedValue(noConnection);
      await expect(
        providerWith(client).confirmPayment('pi_1'),
      ).rejects.toMatchObject({
        response: { code: 'PAYMENT_PROVIDER_UNAVAILABLE' },
      });
    });
  });

  it.each([
    ['succeeded', 'paid'],
    ['requires_action', 'action_required'],
    ['requires_payment_method', 'not_paid'],
    ['canceled', 'not_paid'],
    ['requires_confirmation', 'processing'],
    ['processing', 'processing'],
  ])('getPayment turns %s into %s', async (stripeStatus, status) => {
    client.paymentIntents.retrieve.mockResolvedValue({ status: stripeStatus });
    await expect(
      providerWith(client).getPayment('pi_1'),
    ).resolves.toMatchObject({ status });
  });

  it('cancelPayment says "paid" when it was already too late', async () => {
    client.paymentIntents.cancel.mockRejectedValue(
      invalidRequest('payment_intent_unexpected_state'),
    );
    client.paymentIntents.retrieve.mockResolvedValue({ status: 'succeeded' });
    await expect(
      providerWith(client).cancelPayment('pi_1'),
    ).resolves.toMatchObject({ status: 'paid' });
  });

  it('refundPayment is safe to call twice, and fails when Stripe is down', async () => {
    await providerWith(client).refundPayment('pi_1', 'payment-1');
    expect(client.refunds.create).toHaveBeenCalledWith(
      { payment_intent: 'pi_1' },
      { idempotencyKey: 'docura-refund-payment-1' },
    );
    client.refunds.create.mockRejectedValue(
      invalidRequest('charge_already_refunded'),
    );
    await expect(
      providerWith(client).refundPayment('pi_1', 'payment-1'),
    ).resolves.toBeUndefined();

    client.refunds.create.mockRejectedValue(noConnection);
    await expect(
      providerWith(client).refundPayment('pi_1', 'payment-1'),
    ).rejects.toMatchObject({
      response: { code: 'PAYMENT_PROVIDER_UNAVAILABLE' },
    });
  });

  describe('readWebhook', () => {
    const body = (object: object) =>
      JSON.stringify({ object: 'event', data: { object } });
    const sign = (
      payload: string,
      secret = WEBHOOK_SECRET,
      timestamp?: number,
    ) =>
      client.webhooks.generateTestHeaderString({ payload, secret, timestamp });
    const paid = body({ object: 'payment_intent', id: 'pi_1' });

    it('returns the id of the payment', () => {
      expect(
        providerWith(client).readWebhook(Buffer.from(paid), sign(paid)),
      ).toBe('pi_1');
    });

    it('returns null for events about something else', () => {
      const other = body({ object: 'customer', id: 'cus_1' });
      expect(
        providerWith(client).readWebhook(Buffer.from(other), sign(other)),
      ).toBeNull();
    });

    it('refuses a wrong secret, a changed body and an old message', () => {
      const provider = providerWith(client);
      const anHourAgo = Math.floor(Date.now() / 1000) - 3600;
      const changed = paid.replace('pi_1', 'pi_2');
      for (const [payload, signature] of [
        [paid, sign(paid, 'whsec_other')],
        [changed, sign(paid)],
        [paid, sign(paid, WEBHOOK_SECRET, anHourAgo)],
        [paid, 'nonsense'],
      ]) {
        expect(() =>
          provider.readWebhook(Buffer.from(payload), signature),
        ).toThrow('The webhook signature is not valid.');
      }
    });

    it('is off when STRIPE_WEBHOOK_SECRET is not set', () => {
      expect(() =>
        providerWith(client, '').readWebhook(Buffer.from(paid), sign(paid)),
      ).toThrow('Card payments are not set up on this server.');
    });
  });
});
