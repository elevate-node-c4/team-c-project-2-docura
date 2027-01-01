import { z } from 'zod';

const format = z.enum(['pdf', 'image']);

/** The "Select type" popup. */
export const downloadLinkSchema = z.strictObject({
  format: format.meta({ example: 'pdf' }),
});

/** What we put in the link. The app sends it back without changing it. */
export const downloadSchema = z.strictObject({
  format,
  expires: z.coerce.number().int(),
  signature: z.string().max(100),
});

export type PrescriptionFormat = z.output<typeof format>;
export type DownloadLinkDto = z.output<typeof downloadLinkSchema>;
export type DownloadDto = z.output<typeof downloadSchema>;
