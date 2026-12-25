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
