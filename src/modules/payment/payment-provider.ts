/**
 * What the payment provider says about a payment:
 * - paid: the money was taken.
 * - action_required: the bank asks the patient to confirm (3-D Secure).
 * - processing: the provider doesn't know yet.
 * - not_paid: declined, cancelled or never confirmed. No money was taken.
 */
export interface ProviderPayment {
  status: 'paid' | 'action_required' | 'processing' | 'not_paid';
  clientSecret?: string; // for the app, to open the bank's screen
  declineCode?: string;
  card?: { brand: string; last4: string };
}

/**
 * Taking money, behind a small class so the tests can use a fake one.
 * The real one is StripePaymentProvider, in src/stripe.
 *
 * A payment has two steps. createPayment() takes no money and gives us an id, which we
 * save. Only confirmPayment() takes money. So whatever goes wrong after that, we have
 * an id to ask about.
 */
export abstract class PaymentProvider {
  /** Returns the provider's id, or null when it refuses this card or amount. */
  abstract createPayment(payment: {
    paymentId: string;
    amountPiastres: number;
    cardRef: string;
    customerRef?: string; // the owner of a saved card
  }): Promise<string | null>;

  /** Takes the money. If this throws, we don't know: ask getPayment() later. */
  abstract confirmPayment(ref: string): Promise<ProviderPayment>;

  abstract getPayment(ref: string): Promise<ProviderPayment>;

  /** Makes sure it can't be paid any more. Answers "paid" if it was already too late. */
  abstract cancelPayment(ref: string): Promise<ProviderPayment>;

  /** Gives all the money back. Safe to call twice. */
  abstract refundPayment(ref: string, paymentId: string): Promise<void>;

  /**
   * Checks that a webhook really comes from the provider, and returns the id of the
   * payment it is about, or null when it is about something else.
   */
  abstract readWebhook(body: Buffer, signature: string): string | null;
}
