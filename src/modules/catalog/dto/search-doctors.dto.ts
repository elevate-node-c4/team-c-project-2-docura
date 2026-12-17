import { z } from 'zod';
import {
  doctorTitleEnum,
  genderEnum,
  placeTypeEnum,
} from '../../../database/schema';

/** In the app, 1000 EGP means "1000 EGP and above". */
export const HIGHEST_PRICE = 1000;

// A filter with checkboxes. Both ways work in the URL:
// ?gender=male,female and ?gender=male&gender=female
function checkboxes<T extends string>(options: readonly T[]) {
  return z
    .union([z.string(), z.array(z.string())])
    .default([])
    .transform((value) => {
      const chosen = String(value)
        .split(',')
        .filter((item) => item !== '');
      return [...new Set(chosen)]; // a Set removes repeated values
    })
    .refine(
      (chosen) => chosen.every((item) => options.includes(item as T)),
      `Choose from: ${options.join(', ')}`,
    )
    .transform((chosen) => chosen as T[]);
}

// abort: after a wrong price, do not also compare min with max.
const wrongPrice = {
  error: `Enter a whole number from 0 to ${HIGHEST_PRICE}`,
  abort: true,
};
const price = z
  .string(wrongPrice)
  .regex(/^\d+$/, wrongPrice)
  .transform(Number)
  .refine((amount) => amount <= HIGHEST_PRICE, wrongPrice)
  .optional();

export const searchDoctorsSchema = z
  .strictObject({
    q: z
      .string()
      .trim()
      .max(120)
      .refine((text) => !text.includes('\0'), 'Invalid search text')
      .optional(),
    sort: z
      .enum(['recommended', 'price_low_to_high', 'price_high_to_low'])
      .default('recommended'),
    page: z.coerce.number().int().min(1).max(1000).default(1),
    limit: z.coerce.number().int().min(1).max(50).default(10),

    // The nine filters (CAT-4). A filter that is not sent does not limit anything.
    gender: checkboxes(genderEnum.enumValues),
    availability: checkboxes(['any_day', 'today', 'tomorrow']),
    place: checkboxes(placeTypeEnum.enumValues),
    title: checkboxes(doctorTitleEnum.enumValues),
    governorateId: z.uuid().optional(),
    cityId: z.uuid().optional(),
    specialtyId: z.uuid().optional(),
    minPrice: price,
    maxPrice: price,
    minRating: z
      .enum(['1', '2', '3', '4', '5'], 'Choose from 1 to 5 stars')
      .transform(Number)
      .optional(),
  })
  .refine(
    (query) => (query.minPrice ?? 0) <= (query.maxPrice ?? HIGHEST_PRICE),
    { path: ['minPrice'], message: 'Min price cannot be more than max price' },
  );

export type SearchDoctorsDto = z.output<typeof searchDoctorsSchema>;
