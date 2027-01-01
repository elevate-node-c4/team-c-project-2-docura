import { HttpException, Inject, Injectable } from '@nestjs/common';
import { REDIS, type RedisClient } from '../../redis/redis.module';
import { AuthErrors } from './auth.errors';
import type { GuestIdentity } from './guest-sessions.service';

const DAILY_LIMIT = 10;
const ONE_DAY_MS = 86_400_000;

@Injectable()
export class GuestAiQuotaService {
  constructor(@Inject(REDIS) private readonly redis: RedisClient) {}

  /** Call exactly once before sending an accepted guest message to the AI provider. */
  async reserveMessage(guest: GuestIdentity): Promise<void> {
    return this.reserve('guest-ai:' + guest.deviceId, DAILY_LIMIT);
  }
  reservePatient(userId: string) {
    return this.reserve('patient-ai:' + userId, 50);
  }
  private async reserve(scope: string, limit: number) {
    const now = Date.now();
    const day = Math.floor(now / ONE_DAY_MS);
    const retryAfterSeconds = Math.ceil(((day + 1) * ONE_DAY_MS - now) / 1000);
    const key = `docura:v1:quota:${scope}:${day}`;
    let reservation: unknown;
    try {
      [reservation] = await this.redis
        .multi()
        .incr(key)
        .expire(key, retryAfterSeconds, 'NX')
        .exec();
    } catch {
      throw AuthErrors.temporarilyUnavailable();
    }
    if (typeof reservation !== 'number')
      throw AuthErrors.temporarilyUnavailable();
    if (reservation > limit && limit !== DAILY_LIMIT)
      throw new HttpException(
        {
          statusCode: 429,
          code: 'AI_LIMIT_REACHED',
          message: 'Daily message limit reached.',
          details: { retryAfterSeconds },
        },
        429,
      );
    if (reservation > limit)
      throw AuthErrors.guestAiLimitReached(retryAfterSeconds);
  }
}
