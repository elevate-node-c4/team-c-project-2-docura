import {
  type CanActivate,
  type ExecutionContext,
  Injectable,
  SetMetadata,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Reflector } from '@nestjs/core';
import { and, eq, isNull } from 'drizzle-orm';
import type { Request } from 'express';
import { z } from 'zod';
import { type Database, InjectDb } from '../../database/database.module';
import { userSessions, users } from '../../database/schema';
import { AuthErrors } from './auth.errors';
import {
  GUEST_TOKEN_HEADER,
  type GuestIdentity,
  GuestSessionsService,
} from './guest-sessions.service';

export interface AuthUser {
  userId: string;
  sessionId: string;
  emailVerified: boolean;
}

export type AuthRequest = Request & { user?: AuthUser; guest?: GuestIdentity };

const ACCESS_LEVEL = Symbol('access-level');
type AccessLevel = 'public' | 'guest' | 'signed-in';
const accessTokenClaims = z.object({
  sub: z.uuid(),
  sid: z.uuid(),
  emailVerified: z.boolean(),
});

/**
 * Access levels, lowest to highest (§10.A.5). A route with no decorator needs a
 * verified patient (deny by default).
 */
export const Public = () => SetMetadata(ACCESS_LEVEL, 'public');
export const GuestAllowed = () => SetMetadata(ACCESS_LEVEL, 'guest');
/** Any signed-in user, verified or not, e.g. signing out. Guests are refused. */
export const SignedIn = () => SetMetadata(ACCESS_LEVEL, 'signed-in');

@Injectable()
export class AccessTokenGuard implements CanActivate {
  constructor(
    private readonly jwt: JwtService,
    @InjectDb() private readonly db: Database,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<AuthRequest>();
    const [scheme, token] = (request.headers.authorization ?? '').split(' ');
    if (scheme !== 'Bearer' || !token) throw AuthErrors.unauthenticated();

    let payload: z.output<typeof accessTokenClaims>;
    try {
      payload = accessTokenClaims.parse(await this.jwt.verifyAsync(token));
    } catch {
      throw AuthErrors.unauthenticated();
    }

    const [session] = await this.db
      .select({ emailVerifiedAt: users.emailVerifiedAt })
      .from(userSessions)
      .innerJoin(users, eq(users.id, userSessions.userId))
      .where(
        and(
          eq(userSessions.id, payload.sid),
          eq(userSessions.userId, payload.sub),
          isNull(userSessions.revokedAt),
        ),
      );
    if (!session) throw AuthErrors.unauthenticated();
    request.user = {
      userId: payload.sub,
      sessionId: payload.sid,
      emailVerified: payload.emailVerified && session.emailVerifiedAt !== null,
    };
    return true;
  }
}

@Injectable()
export class EmailVerifiedGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const { user } = context.switchToHttp().getRequest<AuthRequest>();
    if (!user) throw AuthErrors.unauthenticated();
    if (!user.emailVerified) throw AuthErrors.emailNotVerified();
    return true;
  }
}

@Injectable()
export class RouteAccessGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly accessToken: AccessTokenGuard,
    private readonly emailVerified: EmailVerifiedGuard,
    private readonly guests: GuestSessionsService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const level = this.reflector.getAllAndOverride<AccessLevel>(ACCESS_LEVEL, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (level === 'public') return true;
    // Throws 401 without a valid access token for a live session.
    if (level === 'signed-in') return this.accessToken.canActivate(context);

    const request = context.switchToHttp().getRequest<AuthRequest>();
    if (request.headers.authorization)
      await this.accessToken.canActivate(context);

    if (level !== 'guest') return this.emailVerified.canActivate(context);

    const token = request.header(GUEST_TOKEN_HEADER);
    if (!request.user?.emailVerified && token) {
      request.guest = await this.guests.authenticate(token);
    }
    return true;
  }
}
