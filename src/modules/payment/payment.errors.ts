import { HttpStatus } from '@nestjs/common';
import { AppException } from '../../common/errors/app.exception';

export const PaymentErrors = {
  // 404, not 403, also for another user's card: never say that it exists.
  cardNotFound: () =>
    new AppException(HttpStatus.NOT_FOUND, 'CARD_NOT_FOUND', 'Card not found.'),

  cardNotAccepted: (field = 'paymentMethodId') =>
    new AppException(
      HttpStatus.BAD_REQUEST,
      'CARD_NOT_ACCEPTED',
      'This card could not be saved. Check the card details and try again.',
      { field },
    ),

  cardExpired: () =>
    new AppException(
      HttpStatus.BAD_REQUEST,
      'CARD_EXPIRED',
      'This card has expired. Use another card.',
      { field: 'paymentMethodId' },
    ),

  // The Failed screen. The bank's reason stays in our database: it can be sensitive.
  declined: () =>
    new AppException(
      HttpStatus.PAYMENT_REQUIRED,
      'PAYMENT_DECLINED',
      "Payment Failed, We couldn't process your payment. Please check your card details",
      { details: { charged: false, actions: ['TRY_AGAIN', 'GO_HOME'] } },
    ),

  paymentNotFound: () =>
    new AppException(
      HttpStatus.NOT_FOUND,
      'PAYMENT_NOT_FOUND',
      'Payment not found.',
    ),

  // Rare: paid, but the slot was gone. The money goes back by itself.
  refunded: () =>
    new AppException(
      HttpStatus.CONFLICT,
      'PAYMENT_REFUNDED',
      'This slot is no longer available, so we are returning your payment. Choose another time.',
    ),

  idempotencyKeyRequired: () =>
    new AppException(
      HttpStatus.BAD_REQUEST,
      'IDEMPOTENCY_KEY_REQUIRED',
      'Send an Idempotency-Key header: a new id for each checkout, up to 100 letters, digits, - or _.',
      { field: 'Idempotency-Key' },
    ),

  idempotencyKeyReused: () =>
    new AppException(
      HttpStatus.CONFLICT,
      'IDEMPOTENCY_KEY_REUSED',
      'This Idempotency-Key was already used for another checkout. Use a new one.',
      { field: 'Idempotency-Key' },
    ),

  invalidWebhook: () =>
    new AppException(
      HttpStatus.BAD_REQUEST,
      'INVALID_WEBHOOK_SIGNATURE',
      'The webhook signature is not valid.',
    ),

  notConfigured: () =>
    new AppException(
      HttpStatus.SERVICE_UNAVAILABLE,
      'PAYMENTS_NOT_CONFIGURED',
      'Card payments are not set up on this server.',
    ),

  providerUnavailable: () =>
    new AppException(
      HttpStatus.SERVICE_UNAVAILABLE,
      'PAYMENT_PROVIDER_UNAVAILABLE',
      'Card payments are not available right now. Try again in a moment.',
    ),
};
