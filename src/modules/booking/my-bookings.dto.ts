import { z } from 'zod';

export const myBookingsSchema = z.strictObject({
  tab: z.enum(['all', 'upcoming', 'completed', 'cancelled']).default('all'),
  page: z.coerce.number().int().min(1).max(1000).default(1),
  limit: z.coerce.number().int().min(1).max(50).default(10),
});

export type MyBookingsDto = z.output<typeof myBookingsSchema>;
