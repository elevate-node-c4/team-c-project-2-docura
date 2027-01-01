import { z } from 'zod';
import {
  DEFAULT_PAGE_SIZE,
  MAX_PAGE_SIZE,
  NOTIFICATION_GROUPS,
} from './notification-inbox';

const group = z.enum(NOTIFICATION_GROUPS, {
  error: `Choose from: ${NOTIFICATION_GROUPS.join(', ')}`,
});

/**
 * Without `group` the answer holds the first page of both groups (the whole screen).
 * With `group` it holds that group only, and `cursor` asks for the page after the last one.
 */
export const listNotificationsSchema = z
  .strictObject({
    group: group.optional(),
    cursor: z.string().min(1).max(300).optional(),
    limit: z.coerce
      .number()
      .int()
      .min(1)
      .max(MAX_PAGE_SIZE)
      .default(DEFAULT_PAGE_SIZE),
  })
  .refine((query) => !query.cursor || query.group, {
    error: 'Choose a group to continue from a cursor',
    path: ['group'],
  });
export type ListNotificationsQuery = z.output<typeof listNotificationsSchema>;

export const markAllReadSchema = z.strictObject({ group });
export type MarkAllReadDto = z.output<typeof markAllReadSchema>;
