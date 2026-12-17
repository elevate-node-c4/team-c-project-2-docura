import { sql } from 'drizzle-orm';
import {
  check,
  index,
  pgTable,
  smallint,
  text,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { citext, createdAt, timestamptz } from './column-types';
import { codePurposeEnum, genderEnum } from './enums';

export const users = pgTable(
  'users',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    name: text('name').notNull(),
    avatarUrl: text('avatar_url'),
    email: citext('email').notNull().unique(), 
    phone: text('phone').notNull(),
    gender: genderEnum('gender').notNull(),
    passwordHash: text('password_hash').notNull(),
    emailVerifiedAt: timestamptz('email_verified_at'),
    createdAt: createdAt(),
  },
  (t) => [
    check(
      'users_phone_egyptian_mobile',
      sql`${t.phone} ~ '^01[0125][0-9]{8}$'`,
    ),
  ],
);

export const verificationCodes = pgTable(
  'verification_codes',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    purpose: codePurposeEnum('purpose').notNull(),
    codeHash: text('code_hash').notNull(),
    failedAttempts: smallint('failed_attempts').notNull().default(0),
    expiresAt: timestamptz('expires_at').notNull(),
    verifiedAt: timestamptz('verified_at'), 
    consumedAt: timestamptz('consumed_at'),
    invalidatedAt: timestamptz('invalidated_at'),
    createdAt: createdAt(),
  },
  (t) => [
    check(
      'verification_codes_failed_attempts_range',
      sql`${t.failedAttempts} BETWEEN 0 AND 5`,
    ),
    check(
      'verification_codes_expires_after_created',
      sql`${t.expiresAt} > ${t.createdAt}`,
    ),
    uniqueIndex('verification_codes_one_live')
      .on(t.userId, t.purpose)
      .where(sql`${t.consumedAt} IS NULL AND ${t.invalidatedAt} IS NULL`),
  ],
);

export const userSessions = pgTable(
  'user_sessions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    createdAt: createdAt(),
    revokedAt: timestamptz('revoked_at'),
  },
  (t) => [
    index('user_sessions_active_by_user')
      .on(t.userId)
      .where(sql`${t.revokedAt} IS NULL`),
  ],
);

export const refreshTokens = pgTable(
  'refresh_tokens',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    sessionId: uuid('session_id')
      .notNull()
      .references(() => userSessions.id, { onDelete: 'cascade' }),
    tokenHash: text('token_hash').notNull().unique(),
    expiresAt: timestamptz('expires_at').notNull(),
    rotatedAt: timestamptz('rotated_at'),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('refresh_tokens_one_current')
      .on(t.sessionId)
      .where(sql`${t.rotatedAt} IS NULL`),
  ],
);

export const passwordResetAuthorizations = pgTable(
  'password_reset_authorizations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    tokenHash: text('token_hash').notNull().unique(),
    expiresAt: timestamptz('expires_at').notNull(),
    consumedAt: timestamptz('consumed_at'),
    createdAt: createdAt(),
  },
  (t) => [
    index('password_reset_authorizations_user_id_idx').on(t.userId),
    check(
      'password_reset_authorizations_expires_after_created',
      sql`${t.expiresAt} > ${t.createdAt}`,
    ),
  ],
);

export type User = typeof users.$inferSelect;
export type NewUser = typeof users.$inferInsert;
export type VerificationCode = typeof verificationCodes.$inferSelect;
export type NewVerificationCode = typeof verificationCodes.$inferInsert;
export type UserSession = typeof userSessions.$inferSelect;
export type NewUserSession = typeof userSessions.$inferInsert;
export type RefreshToken = typeof refreshTokens.$inferSelect;
export type NewRefreshToken = typeof refreshTokens.$inferInsert;
export type PasswordResetAuthorization =
  typeof passwordResetAuthorizations.$inferSelect;
export type NewPasswordResetAuthorization =
  typeof passwordResetAuthorizations.$inferInsert;
