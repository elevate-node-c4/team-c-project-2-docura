import type { DomainEvent } from '../../common/events/event-bus';

export const PaymentEventNames = {
  refunded: 'payment.refunded',
} as const;

/** The patient was charged, but the slot could not be booked, so the money went back. */
export type PaymentRefundedEvent = DomainEvent<
  typeof PaymentEventNames.refunded,
  { paymentId: string; userId: string; amountPiastres: number }
>;
