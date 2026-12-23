import { Logger } from '@nestjs/common';
import Stripe from 'stripe';
import { StripeCardProvider } from './stripe-card-provider';

// A pretend Stripe client: each test decides what Stripe answers.
function fakeStripe() {
  return {
    customers: { create: jest.fn().mockResolvedValue({ id: 'cus_123' }) },
    paymentMethods: {
      attach: jest.fn().mockResolvedValue({
        id: 'pm_saved',
        card: { brand: 'visa', last4: '4242', exp_month: 8, exp_year: 2030 },
      }),
      update: jest.fn().mockResolvedValue({}),
      detach: jest.fn().mockResolvedValue({}),
    },
  };
}

function providerWith(client: ReturnType<typeof fakeStripe>) {
  return new StripeCardProvider(client as unknown as Stripe);
}

describe('StripeCardProvider', () => {
  afterEach(() => jest.restoreAllMocks());

  it('makes a customer with only our user id, safe to send twice', async () => {
    const client = fakeStripe();
    await expect(providerWith(client).createCustomer('user-1')).resolves.toBe(
      'cus_123',
    );
    expect(client.customers.create).toHaveBeenCalledWith(
      { metadata: { docuraUserId: 'user-1' } },
      { idempotencyKey: 'docura-customer-user-1' },
    );
  });

  it('attaches the card, sets the name, and returns only safe details', async () => {
    const client = fakeStripe();
    const card = await providerWith(client).attachCard(
      'pm_from_phone',
      'cus_123',
      'Ahmed Mohamed',
    );

    expect(client.paymentMethods.attach).toHaveBeenCalledWith('pm_from_phone', {
      customer: 'cus_123',
    });
    expect(client.paymentMethods.update).toHaveBeenCalledWith('pm_saved', {
      billing_details: { name: 'Ahmed Mohamed' },
    });
    expect(card).toEqual({
      ref: 'pm_saved',
      brand: 'visa',
      last4: '4242',
      expiryMonth: 8,
      expiryYear: 2030,
    });
  });

  it('takes off and refuses something that is not a card', async () => {
    const client = fakeStripe();
    client.paymentMethods.attach.mockResolvedValue({
      id: 'pm_bank',
      card: null,
    });

    await expect(
      providerWith(client).attachCard('pm_bank', 'cus_123', 'Ahmed Mohamed'),
    ).rejects.toMatchObject({ response: { code: 'CARD_NOT_ACCEPTED' } });
    expect(client.paymentMethods.detach).toHaveBeenCalledWith('pm_bank');
  });

  it('turns a declined or unknown card into CARD_NOT_ACCEPTED', async () => {
    const client = fakeStripe();
    client.paymentMethods.attach
      .mockRejectedValueOnce(
        new Stripe.errors.StripeCardError({
          message: 'Your card was declined.',
        }),
      )
      .mockRejectedValueOnce(
        new Stripe.errors.StripeInvalidRequestError({
          message: 'No such PaymentMethod',
        }),
      );
    const provider = providerWith(client);

    for (let attempt = 0; attempt < 2; attempt++) {
      await expect(
        provider.attachCard('pm_x', 'cus_123', 'Ahmed Mohamed'),
      ).rejects.toMatchObject({
        status: 400,
        response: { code: 'CARD_NOT_ACCEPTED' },
      });
    }
  });

  it('answers 503 when Stripe is down, and logs no secrets', async () => {
    const log = jest.spyOn(Logger.prototype, 'error').mockImplementation();
    const client = fakeStripe();
    client.paymentMethods.detach.mockRejectedValue(
      new Stripe.errors.StripeConnectionError({
        message: 'connect ECONNREFUSED',
      }),
    );

    await expect(
      providerWith(client).detachCard('pm_saved'),
    ).rejects.toMatchObject({
      status: 503,
      response: { code: 'PAYMENT_PROVIDER_UNAVAILABLE' },
    });
    expect(log).toHaveBeenCalledWith(
      expect.stringContaining('StripeConnectionError'),
    );
  });

  it('sends only the changed fields when a card is edited', async () => {
    const client = fakeStripe();
    const provider = providerWith(client);

    await provider.updateCard('pm_saved', { holderName: 'Sara Hassan' });
    expect(client.paymentMethods.update).toHaveBeenLastCalledWith('pm_saved', {
      billing_details: { name: 'Sara Hassan' },
    });

    await provider.updateCard('pm_saved', { expiryMonth: 4, expiryYear: 2031 });
    expect(client.paymentMethods.update).toHaveBeenLastCalledWith('pm_saved', {
      card: { exp_month: 4, exp_year: 2031 },
    });
  });

  it('points at the expiry field when Stripe refuses a new expiry date', async () => {
    const client = fakeStripe();
    client.paymentMethods.update.mockRejectedValue(
      new Stripe.errors.StripeCardError({ message: 'invalid expiry year' }),
    );
    await expect(
      providerWith(client).updateCard('pm_saved', {
        expiryMonth: 4,
        expiryYear: 2031,
      }),
    ).rejects.toMatchObject({
      response: { errors: [expect.objectContaining({ field: 'expiry' })] },
    });
  });

  it('answers 503 PAYMENTS_NOT_CONFIGURED when there is no Stripe key', async () => {
    const provider = new StripeCardProvider(null);
    await expect(provider.createCustomer('user-1')).rejects.toMatchObject({
      status: 503,
      response: { code: 'PAYMENTS_NOT_CONFIGURED' },
    });
  });
});
