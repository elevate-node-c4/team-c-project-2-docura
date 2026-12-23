/** What the payment provider tells us about a card. Never the card number or CCV. */
export interface ProviderCard {
  ref: string; // the provider's id for the card, e.g. "pm_..."
  brand: string;
  last4: string;
  expiryMonth: number;
  expiryYear: number;
}

export interface CardChanges {
  holderName?: string;
  expiryMonth?: number;
  expiryYear?: number;
}

/**
 * The payment provider, behind a small class so the tests can use a fake one.
 * The real one is StripeCardProvider, in src/stripe.
 */
export abstract class CardProvider {
  /** Creates this user's customer at the provider and returns its id. */
  abstract createCustomer(userId: string): Promise<string>;

  /**
   * Keeps a card on the customer. `token` is the id the phone app got when it sent
   * the card to the provider. Throws CARD_NOT_ACCEPTED if the provider refuses it.
   */
  abstract attachCard(
    token: string,
    customerRef: string,
    holderName: string,
  ): Promise<ProviderCard>;

  abstract updateCard(ref: string, changes: CardChanges): Promise<void>;

  /** Removes the card from the customer, so it can't be charged again. */
  abstract detachCard(ref: string): Promise<void>;
}
