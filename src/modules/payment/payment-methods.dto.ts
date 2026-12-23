import { z } from 'zod';
import { isExpired } from './card-expiry';

// The examples fill in the form on the Swagger page (/api/docs).

// Letters (English or Arabic), spaces, dots, apostrophes and dashes.
const holderName = z
  .string({ error: 'Enter Full Name' })
  .trim()
  .min(2, 'Enter Full Name')
  .max(60, 'Enter at most 60 characters')
  .regex(/^[\p{L} .'-]+$/u, 'Enter Full Name')
  .meta({ example: 'Ahmed Mohamed' });

// The phone app sends the card number, CCV and expiry date to Stripe and gets
// back an id like "pm_1QfX...". Only that id comes to our server.
export const paymentMethodId = z
  .string({ error: 'Enter Card Number' })
  .trim()
  .regex(/^pm_\w{1,250}$/, 'Send the Stripe id of the card (starts with pm_)')
  .meta({ example: 'pm_card_visa' }); // Stripe's test Visa card

export const addCardSchema = z.strictObject({ paymentMethodId, holderName });

// "MM/YY", as on the Add New Card screen.
const expiry = z
  .string({ error: 'Enter Expiry Date' })
  .regex(/^(0[1-9]|1[0-2])\/\d{2}$/, 'Enter Expiry Date as MM/YY')
  .meta({ example: '08/30' })
  .transform((text) => ({
    month: Number(text.slice(0, 2)),
    year: 2000 + Number(text.slice(3)),
  }))
  .refine(
    (date) => !isExpired(date.month, date.year),
    'This date has passed. Enter the expiry date on the card',
  );

// Editing changes only the name and expiry date, never the card number (BOOK-3).
export const editCardSchema = z
  .strictObject({
    holderName: holderName.optional(),
    expiry: expiry.optional(),
  })
  .refine(
    (body) => body.holderName !== undefined || body.expiry !== undefined,
    'Send holderName, expiry or both',
  );

export type AddCardDto = z.output<typeof addCardSchema>;
export type EditCardDto = z.output<typeof editCardSchema>;
