import { createHash, randomBytes } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { and, eq, gt, isNull, sql } from 'drizzle-orm';
import {
  type DbOrTx,
  type Transaction,
} from '../../../database/database.module';
import { passwordResetAuthorizations } from '../../../database/schema';

export const RESET_TOKEN_TTL_SECONDS = 10 * 60; // 10 minutes

export interface ActiveResetAuthorization {
  id: string;
  userId: string;
  expiresAt: Date;
  consumedAt: Date | null;
}

@Injectable()
export class PasswordResetAuthorizationsRepository {
  async create(
    tx: DbOrTx,
    userId: string,
  ): Promise<{ token: string; expiresAt: Date }> {
    await this.invalidateAllForUser(tx, userId);
    const token = randomBytes(32).toString('base64url');
    const [row] = await tx
      .insert(passwordResetAuthorizations)
      .values({
        userId,
        tokenHash: hashResetToken(token),
        expiresAt: sql`now() + make_interval(secs => ${RESET_TOKEN_TTL_SECONDS})`,
      })
      .returning({ expiresAt: passwordResetAuthorizations.expiresAt });
    return { token, expiresAt: row.expiresAt };
  }

  async findActiveForUpdate(
    tx: Transaction,
    token: string,
  ): Promise<ActiveResetAuthorization | undefined> {
    const [row] = await tx
      .select({
        id: passwordResetAuthorizations.id,
        userId: passwordResetAuthorizations.userId,
        expiresAt: passwordResetAuthorizations.expiresAt,
        consumedAt: passwordResetAuthorizations.consumedAt,
      })
      .from(passwordResetAuthorizations)
      .where(
        and(
          eq(passwordResetAuthorizations.tokenHash, hashResetToken(token)),
          gt(passwordResetAuthorizations.expiresAt, sql`now()`),
          isNull(passwordResetAuthorizations.consumedAt),
        ),
      )
      .for('update');
    return row;
  }

  async consume(tx: DbOrTx, id: string): Promise<boolean> {
    const [row] = await tx
      .update(passwordResetAuthorizations)
      .set({ consumedAt: sql`now()` })
      .where(
        and(
          eq(passwordResetAuthorizations.id, id),
          isNull(passwordResetAuthorizations.consumedAt),
          gt(passwordResetAuthorizations.expiresAt, sql`now()`),
        ),
      )
      .returning({ id: passwordResetAuthorizations.id });
    return row !== undefined;
  }

  async invalidateAllForUser(tx: DbOrTx, userId: string): Promise<void> {
    await tx
      .update(passwordResetAuthorizations)
      .set({ consumedAt: sql`now()` })
      .where(
        and(
          eq(passwordResetAuthorizations.userId, userId),
          isNull(passwordResetAuthorizations.consumedAt),
        ),
      );
  }
}

export function hashResetToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}
