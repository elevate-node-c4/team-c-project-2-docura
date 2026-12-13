import { Injectable } from '@nestjs/common';
import { and, eq, isNull, sql } from 'drizzle-orm';
import type { DbOrTx } from '../../../database/database.module';
import { refreshTokens, userSessions, users } from '../../../database/schema';

@Injectable()
export class SessionsRepository {
  /** Ends every active session of the user. Returns how many were ended. */
  async revokeAllForUser(db: DbOrTx, userId: string): Promise<number> {
    const ended = await db
      .update(userSessions)
      .set({ revokedAt: sql`now()` })
      .where(
        and(eq(userSessions.userId, userId), isNull(userSessions.revokedAt)),
      )
      .returning({ id: userSessions.id });

    return ended.length;
  }

  /** Ends one session, without affecting the user's other devices. */
  async revokeSession(db: DbOrTx, sessionId: string): Promise<boolean> {
    const ended = await db
      .update(userSessions)
      .set({ revokedAt: sql`now()` })
      .where(
        and(
          eq(userSessions.id, sessionId),
          isNull(userSessions.revokedAt),
        ),
      )
      .returning({ id: userSessions.id });

    return ended.length > 0;
  }

  async createSession(db: DbOrTx, userId: string): Promise<string> {
    const [session] = await db
      .insert(userSessions)
      .values({ userId })
      .returning({ id: userSessions.id });

    return session.id;
  }

  async createRefreshToken(
    db: DbOrTx,
    token: { sessionId: string; tokenHash: string; ttlDays: number },
  ): Promise<Date> {
    const [row] = await db
      .insert(refreshTokens)
      .values({
        sessionId: token.sessionId,
        tokenHash: token.tokenHash,
        expiresAt: sql`now() + make_interval(days => ${token.ttlDays})`,
      })
      .returning({ expiresAt: refreshTokens.expiresAt });

    return row.expiresAt;
  }

  /** Finds and locks a refresh-token row and its owning session. */
  async findRefreshTokenForUpdate(db: DbOrTx, tokenHash: string) {
    const [row] = await db
      .select({
        id: refreshTokens.id,
        sessionId: refreshTokens.sessionId,
        tokenHash: refreshTokens.tokenHash,
        expiresAt: refreshTokens.expiresAt,
        rotatedAt: refreshTokens.rotatedAt,
        revokedAt: userSessions.revokedAt,
        userId: userSessions.userId,
        emailVerifiedAt: users.emailVerifiedAt,
      })
      .from(refreshTokens)
      .innerJoin(
        userSessions,
        eq(refreshTokens.sessionId, userSessions.id),
      )
      .innerJoin(users, eq(userSessions.userId, users.id))
      .where(eq(refreshTokens.tokenHash, tokenHash))
      .for('update');

    return row ?? null;
  }

  /** Marks an existing refresh token as rotated. */
  async markRefreshTokenRotated(
    db: DbOrTx,
    tokenId: string,
  ): Promise<boolean> {
    const updated = await db
      .update(refreshTokens)
      .set({ rotatedAt: sql`now()` })
      .where(
        and(
          eq(refreshTokens.id, tokenId),
          isNull(refreshTokens.rotatedAt),
        ),
      )
      .returning({ id: refreshTokens.id });

    return updated.length > 0;
  }
}
