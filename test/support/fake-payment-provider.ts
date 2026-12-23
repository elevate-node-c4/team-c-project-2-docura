import {
  PaymentProvider,
  type ProviderPayment,
} from '../../src/modules/payment/payment-provider';
import { PaymentErrors } from '../../src/modules/payment/payment.errors';

interface FakePayment {
  paymentId: string;
  amountPiastres: number;
  cardRef: string;
  customerRef?: string;
  state: 'new' | 'paid' | 'action_required' | 'declined' | 'cancelled';
  refunds: number;
}

/**
 * Stands in for Stripe in the tests, so they never call the internet. The card id says
 * what happens:
 *   pm_visa_1      is paid
 *   pm_declined_1  is declined by the bank
 *   pm_refused_1   is not accepted at all
 *   pm_3ds_1       the bank asks the patient to confirm: see approve() and reject()
 *   pm_lost_1      is paid, but the answer never reaches us (the connection is cut)
 */
export class FakePaymentProvider extends PaymentProvider {
  readonly payments = new Map<string, FakePayment>();
  /** Stripe is down: every call fails. */
  down = false;
  refundsFail = false;
  /** Runs after the card was charged and before our server gets the answer. */
  beforeAnswer?: (ref: string) => Promise<void>;
  private counter = 0;

  /** The payments made with this card. */
  withCard(cardRef: string) {
    return [...this.payments.values()].filter((p) => p.cardRef === cardRef);
  }

  refOf(cardRef: string): string {
    for (const [ref, payment] of this.payments) {
      if (payment.cardRef === cardRef) return ref;
    }
    throw new Error(`No payment with card ${cardRef}`);
  }

  /** The patient confirms on the bank's screen... */
  approve(ref: string) {
    const payment = this.find(ref);
    if (payment.state === 'action_required') payment.state = 'paid';
  }

  /** ...or fails to. */
  reject(ref: string) {
    this.find(ref).state = 'declined';
  }

  createPayment(payment: {
    paymentId: string;
    amountPiastres: number;
    cardRef: string;
    customerRef?: string;
  }): Promise<string | null> {
    if (this.down) return Promise.reject(PaymentErrors.providerUnavailable());
    if (payment.cardRef.startsWith('pm_refused')) return Promise.resolve(null);
    const ref = `pi_${++this.counter}`;
    this.payments.set(ref, { ...payment, state: 'new', refunds: 0 });
    return Promise.resolve(ref);
  }

  async confirmPayment(ref: string): Promise<ProviderPayment> {
    // A little slow, so two requests at the same moment really overlap.
    await new Promise((resolve) => setTimeout(resolve, 50));
    const payment = this.find(ref);
    const kind = payment.cardRef.split('_')[1];
    if (kind === 'declined') payment.state = 'declined';
    else if (kind === '3ds') payment.state = 'action_required';
    else payment.state = 'paid';

    await this.beforeAnswer?.(ref);
    if (kind === 'lost') throw new Error('socket hang up');
    return this.view(ref);
  }

  async getPayment(ref: string): Promise<ProviderPayment> {
    if (this.down) throw PaymentErrors.providerUnavailable();
    return Promise.resolve(this.view(ref));
  }

  async cancelPayment(ref: string): Promise<ProviderPayment> {
    if (this.down) throw PaymentErrors.providerUnavailable();
    const payment = this.find(ref);
    if (payment.state !== 'paid') payment.state = 'cancelled';
    return Promise.resolve(this.view(ref));
  }

  async refundPayment(ref: string): Promise<void> {
    if (this.refundsFail) throw PaymentErrors.providerUnavailable();
    this.find(ref).refunds = 1; // like Stripe: a second refund changes nothing
    return Promise.resolve();
  }

  readWebhook(body: Buffer, signature: string): string | null {
    if (signature !== 'good') throw PaymentErrors.invalidWebhook();
    return (JSON.parse(body.toString()) as { payment: string | null }).payment;
  }

  private find(ref: string): FakePayment {
    const payment = this.payments.get(ref);
    if (!payment) throw new Error(`No payment ${ref}`);
    return payment;
  }

  private view(ref: string): ProviderPayment {
    switch (this.find(ref).state) {
      case 'paid':
        return { status: 'paid', card: { brand: 'visa', last4: '4242' } };
      case 'action_required':
        return { status: 'action_required', clientSecret: `${ref}_secret` };
      case 'new':
        return { status: 'processing' };
      default:
        return { status: 'not_paid', declineCode: 'insufficient_funds' };
    }
  }
}
