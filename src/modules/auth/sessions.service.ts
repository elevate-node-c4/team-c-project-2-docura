import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { createHash, randomBytes } from 'node:crypto';
import { createEvent, EventBus } from '../../common/events/event-bus';
import {
  type Database,
  type DbOrTx,
  InjectDb,
} from '../../database/database.module';
import { AuthErrors } from './auth.errors';
import { AuthEventNames } from './auth.events';
import { SessionsRepository } from './repositories/sessions.repository';

export interface AccessTokenPayload {
  sub: string;
  sid: string;
  emailVerified: boolean;
}

export interface AuthTokens {
  accessToken: string;
  accessTokenExpiresIn: number;
  refreshToken: string;
  refreshTokenExpiresAt: string;
}

export const hashRefreshToken = (token: string): string =>
  createHash('sha256').update(token).digest('hex');

@Injectable()
export class SessionsService {
  private readonly accessTtlSeconds: number;
  private readonly refreshTtlDays: number;

  constructor(
    @InjectDb() private readonly db: Database,
    private readonly jwt: JwtService,
    private readonly sessions: SessionsRepository,
    private readonly events: EventBus,
    config: ConfigService,
  ) {
    this.accessTtlSeconds = Number(
      config.getOrThrow<string>('JWT_ACCESS_TTL_SECONDS'),
    );
    this.refreshTtlDays = Number(
      config.getOrThrow<string>('JWT_REFRESH_TTL_DAYS'),
    );
  }

  endAll(db: DbOrTx, userId: string): Promise<number> {
    return this.sessions.revokeAllForUser(db, userId);
  }

  async signOut(sessionId: string): Promise<boolean> {
    const ended = await this.db.transaction((tx) =>
      this.sessions.revokeSession(tx, sessionId),
    );

    if (ended) {
      this.events.publish(
        createEvent(AuthEventNames.signedOut, { sessionId }),
      );
    }

    return ended;
  }

  async signOutAll(userId: string): Promise<number> {
    const ended = await this.db.transaction((tx) =>
      this.sessions.revokeAllForUser(tx, userId),
    );

    this.events.publish(
      createEvent(AuthEventNames.signedOutAll, {
        userId,
        sessionsEnded: ended,
      }),
    );

    return ended;
  }

  async refresh(rawToken: string): Promise<AuthTokens> {
    if (!rawToken || rawToken.length > 512) {
      throw AuthErrors.invalidRefreshToken();
    }

    const tokenHash = hashRefreshToken(rawToken);
    const newRefreshToken = randomBytes(32).toString('base64url');

    const outcome = await this.db.transaction(async (tx) => {
      const current = await this.sessions.findRefreshTokenForUpdate(
        tx,
        tokenHash,
      );

      if (!current) {
        return { kind: 'invalid' as const };
      }

      if (current.rotatedAt) {
        await this.sessions.revokeSession(tx, current.sessionId);

        return {
          kind: 'reused' as const,
          userId: current.userId,
          sessionId: current.sessionId,
        };
      }

      if (
        current.revokedAt ||
        current.expiresAt.getTime() <= Date.now() ||
        !current.emailVerifiedAt
      ) {
        return { kind: 'invalid' as const };
      }

      const rotated = await this.sessions.markRefreshTokenRotated(
        tx,
        current.id,
      );

      if (!rotated) {
        await this.sessions.revokeSession(tx, current.sessionId);

        return {
          kind: 'reused' as const,
          userId: current.userId,
          sessionId: current.sessionId,
        };
      }

      const refreshTokenExpiresAt =
        await this.sessions.createRefreshToken(tx, {
          sessionId: current.sessionId,
          tokenHash: hashRefreshToken(newRefreshToken),
          ttlDays: this.refreshTtlDays,
        });

      const payload: AccessTokenPayload = {
        sub: current.userId,
        sid: current.sessionId,
        emailVerified: true,
      };

      const accessToken = await this.jwt.signAsync(payload, {
        expiresIn: this.accessTtlSeconds,
      });

      return {
        kind: 'success' as const,
        tokens: {
          accessToken,
          accessTokenExpiresIn: this.accessTtlSeconds,
          refreshToken: newRefreshToken,
          refreshTokenExpiresAt: refreshTokenExpiresAt.toISOString(),
        },
      };
    });

    if (outcome.kind === 'reused') {
      this.events.publish(
        createEvent(AuthEventNames.refreshTokenReused, {
          userId: outcome.userId,
          sessionId: outcome.sessionId,
        }),
      );

      throw AuthErrors.invalidRefreshToken();
    }

    if (outcome.kind === 'invalid') {
      throw AuthErrors.invalidRefreshToken();
    }

    return outcome.tokens;
  }

  async start(
    db: DbOrTx,
    user: { id: string; emailVerified: boolean },
  ): Promise<AuthTokens> {
    const sessionId = await this.sessions.createSession(db, user.id);

    const refreshToken = randomBytes(32).toString('base64url');
    const refreshTokenExpiresAt = await this.sessions.createRefreshToken(db, {
      sessionId,
      tokenHash: hashRefreshToken(refreshToken),
      ttlDays: this.refreshTtlDays,
    });

    const payload: AccessTokenPayload = {
      sub: user.id,
      sid: sessionId,
      emailVerified: user.emailVerified,
    };

    const accessToken = await this.jwt.signAsync(payload, {
      expiresIn: this.accessTtlSeconds,
    });

    return {
      accessToken,
      accessTokenExpiresIn: this.accessTtlSeconds,
      refreshToken,
      refreshTokenExpiresAt: refreshTokenExpiresAt.toISOString(),
    };
  }
}
