import {
  type CardChanges,
  CardProvider,
  type ProviderCard,
} from '../../src/modules/payment/card-provider';
import { PaymentErrors } from '../../src/modules/payment/payment.errors';

const nextYear = new Date().getFullYear() + 1;

const testCards: Record<string, Omit<ProviderCard, 'ref'>> = {
  visa: { brand: 'visa', last4: '4242', expiryMonth: 12, expiryYear: nextYear },
  mastercard: {
    brand: 'mastercard',
    last4: '4444',
    expiryMonth: 6,
    expiryYear: nextYear + 1,
  },
  expired: { brand: 'visa', last4: '0069', expiryMonth: 1, expiryYear: 2020 },
};

/**
 * Stands in for Stripe in the tests, so they never call the internet.
 * Card ids look like Stripe's: "pm_visa_1", "pm_mastercard_2", "pm_expired_1".
 * Any other id (for example "pm_declined_1") is refused, like a declined card.
 */
export class FakeCardProvider extends CardProvider {
  customers: string[] = [];
  cardOwners = new Map<string, string>(); // card id → customer id
  holderNames = new Map<string, string>();
  updates: { ref: string; changes: CardChanges }[] = [];
  detached: string[] = [];
  detachFails = false;
  attachCalls = 0;
  /** Makes Stripe slow, so two requests at the same moment really overlap. */
  attachDelayMs = 0;

  createCustomer(userId: string): Promise<string> {
    // Like Stripe's idempotency key: the same user always gets the same customer.
    const ref = `cus_${userId}`;
    this.customers.push(ref);
    return Promise.resolve(ref);
  }

  async attachCard(
    token: string,
    customerRef: string,
    holderName: string,
  ): Promise<ProviderCard> {
    this.attachCalls++;
    await new Promise((resolve) => setTimeout(resolve, this.attachDelayMs));

    const card = testCards[token.split('_')[1]];
    const owner = this.cardOwners.get(token);
    const refused =
      !card ||
      (owner !== undefined && owner !== customerRef) ||
      this.detached.includes(token);
    if (refused) throw PaymentErrors.cardNotAccepted();

    this.cardOwners.set(token, customerRef);
    this.holderNames.set(token, holderName);
    return { ref: token, ...card };
  }

  updateCard(ref: string, changes: CardChanges): Promise<void> {
    this.updates.push({ ref, changes });
    return Promise.resolve();
  }

  detachCard(ref: string): Promise<void> {
    if (this.detachFails) return Promise.reject(new Error('Stripe is down'));
    this.detached.push(ref);
    return Promise.resolve();
  }
}
