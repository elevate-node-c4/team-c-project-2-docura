import { z } from 'zod';

export const searchDoctorsSchema = z.strictObject({
  q: z
    .string()
    .trim()
    .max(120)
    .refine((text) => !text.includes('\0'), 'Invalid search text')
    .optional(),
  specialtyId: z.uuid().optional(),
  sort: z
    .enum(['recommended', 'price_low_to_high', 'price_high_to_low'])
    .default('recommended'),
  page: z.coerce.number().int().min(1).max(1000).default(1),
  limit: z.coerce.number().int().min(1).max(50).default(10),
});

export type SearchDoctorsDto = z.output<typeof searchDoctorsSchema>;
