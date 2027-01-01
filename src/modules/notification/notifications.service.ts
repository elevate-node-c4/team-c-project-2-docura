import { Injectable } from '@nestjs/common';
import { and, desc, eq, isNull, sql, type SQL } from 'drizzle-orm';
import { type Database, InjectDb } from '../../database/database.module';
import { notifications } from '../../database/schema';
import {
  decodeCursor,
  encodeCursor,
  newestBoundary,
  type NotificationGroup,
} from './notification-inbox';
import type {
  ListNotificationsQuery,
  MarkAllReadDto,
} from './notifications.dto';

@Injectable()
export class NotificationsService {
  constructor(@InjectDb() private readonly db: Database) {}

  /**
   * The inbox. Every query starts from `user_id = me`, so another patient's notifications
   * can never appear, whatever the page marker says.
   */
  async list(userId: string, query: ListNotificationsQuery) {
    const boundary = newestBoundary(await this.databaseNow());
    // One boundary for both groups, so a notification is never in both or in neither.
    const groups: NotificationGroup[] = query.group
      ? [query.group]
      : ['newest', 'old'];
    const pages = await Promise.all(
      groups.map(
        async (name) =>
          [
            name,
            await this.page(userId, name, boundary, query.limit, query.cursor),
          ] as const,
      ),
    );
    return {
      ...Object.fromEntries(pages),
      unreadCount: await this.unreadCount(userId),
    };
  }

  /** "Mark all as Read" on one group. Safe to repeat: a second tap changes nothing. */
  async markAllRead(userId: string, { group }: MarkAllReadDto) {
    const boundary = newestBoundary(await this.databaseNow());
    const updated = await this.db
      .update(notifications)
      .set({ readAt: sql`statement_timestamp()` })
      .where(
        and(
          eq(notifications.userId, userId),
          isNull(notifications.readAt),
          groupCondition(group, boundary),
        ),
      )
      .returning({ id: notifications.id });
    return {
      code: 'NOTIFICATIONS_MARKED_READ',
      message: 'Notifications marked as read',
      data: {
        group,
        updated: updated.length,
        unreadCount: await this.unreadCount(userId),
      },
    };
  }

  async unreadCount(userId: string): Promise<number> {
    const [row] = await this.db
      .select({ count: sql<number>`count(*)::int` })
      .from(notifications)
      .where(
        and(eq(notifications.userId, userId), isNull(notifications.readAt)),
      );
    return row.count;
  }

  private async page(
    userId: string,
    group: NotificationGroup,
    boundary: Date,
    limit: number,
    cursorValue?: string,
  ) {
    const cursor = cursorValue ? decodeCursor(cursorValue) : undefined;
    const rows = await this.db
      .select({
        id: notifications.id,
        type: notifications.type,
        title: notifications.title,
        body: notifications.body,
        params: notifications.params,
        appointmentId: notifications.appointmentId,
        questionId: notifications.questionId,
        readAt: notifications.readAt,
        createdAt: notifications.createdAt,
        createdAtText: sql<string>`${notifications.createdAt}::text`,
      })
      .from(notifications)
      .where(
        and(
          eq(notifications.userId, userId),
          groupCondition(group, boundary),
          cursor
            ? sql`(${notifications.createdAt}, ${notifications.id}) < (${cursor.createdAt}::timestamptz, ${cursor.id}::uuid)`
            : undefined,
        ),
      )
      .orderBy(desc(notifications.createdAt), desc(notifications.id))
      .limit(limit + 1);

    const pageRows = rows.slice(0, limit);
    const last = pageRows.at(-1);
    return {
      items: pageRows.map((row) => ({
        id: row.id,
        type: row.type,
        title: row.title ?? '',
        body: row.body ?? '',
        params: row.params,
        appointmentId: row.appointmentId,
        questionId: row.questionId,
        isRead: row.readAt !== null,
        createdAt: row.createdAt,
      })),
      nextCursor:
        rows.length > limit && last
          ? encodeCursor({ createdAt: last.createdAtText, id: last.id })
          : null,
    };
  }

  /** The database's clock, so the Newest/Old line does not depend on this server's time. */
  private async databaseNow(): Promise<Date> {
    const { rows } = await this.db.execute<{ now: Date | string }>(
      sql`select statement_timestamp() as now`,
    );
    return new Date(rows[0].now);
  }
}

function groupCondition(group: NotificationGroup, boundary: Date): SQL {
  return group === 'newest'
    ? sql`${notifications.createdAt} > ${boundary}`
    : sql`${notifications.createdAt} <= ${boundary}`;
}
