import { z } from 'zod';
import { notificationsErrors } from './notifications.errors';

/** A notification younger than this is "Newest", older ones are "Old" (ENG-1). */
export const NEWEST_WINDOW_HOURS = 24;

export const NOTIFICATION_GROUPS = ['newest', 'old'] as const;
export type NotificationGroup = (typeof NOTIFICATION_GROUPS)[number];

export const DEFAULT_PAGE_SIZE = 20;
export const MAX_PAGE_SIZE = 50;

/**
 * Where the next page starts. `createdAt` is Postgres' own text for the time (microseconds
 * included) so two notifications created in the same millisecond are never skipped or
 * repeated; `id` breaks the tie.
 */
export interface InboxCursor {
  createdAt: string;
  id: string;
}

const cursorShape = z.object({
  createdAt: z
    .string()
    .regex(
      /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(\.\d{1,6})?[+-]\d{2}(:\d{2})?$/,
    ),
  id: z.uuid(),
});

export function encodeCursor(cursor: InboxCursor): string {
  return Buffer.from(JSON.stringify(cursor)).toString('base64url');
}

/** A cursor the client made up or changed answers 400 INVALID_CURSOR, never a 500. */
export function decodeCursor(value: string): InboxCursor {
  try {
    const parsed = cursorShape.safeParse(
      JSON.parse(Buffer.from(value, 'base64url').toString('utf8')),
    );
    if (parsed.success) return parsed.data;
  } catch {
    // fall through to the error below
  }
  throw notificationsErrors.invalidCursor();
}

/** "Newest" if it was created after this moment, otherwise "Old". */
export function newestBoundary(now: Date): Date {
  return new Date(now.getTime() - NEWEST_WINDOW_HOURS * 60 * 60 * 1000);
}

export function groupOf(createdAt: Date, now: Date): NotificationGroup {
  return createdAt.getTime() > newestBoundary(now).getTime() ? 'newest' : 'old';
}
