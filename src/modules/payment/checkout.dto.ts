import { z } from 'zod';
import { paymentMethodId } from './payment-methods.dto';

export const checkoutSchema = z
  .strictObject({
    holdId: z.uuid(),
    // A saved card...
    cardId: z.uuid().optional(),
    // ...or a card for this payment only ("Save Card" is not ticked).
    paymentMethodId: paymentMethodId.optional(),
  })
  .refine(
    (body) =>
      (body.cardId === undefined) !== (body.paymentMethodId === undefined),
    'Send cardId or paymentMethodId, not both',
  )
  .meta({
    // Fills in the form on the Swagger page.
    example: {
      holdId: '11111111-1111-4111-8111-111111111111',
      paymentMethodId: 'pm_card_visa',
    },
  });

export type CheckoutDto = z.output<typeof checkoutSchema>;
