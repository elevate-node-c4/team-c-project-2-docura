import { HttpException, Inject, Injectable, Logger } from '@nestjs/common';
import type { CodePurpose } from '../../database/schema';
import { REDIS, type RedisClient } from '../../redis/redis.module';
import { AuthErrors } from './auth.errors';

export const OTP_LIMITS = {
  COOLDOWN_SECONDS: 60,
  MAX_RESENDS_PER_CODE: 3,
  MAX_CODES_PER_HOUR: 5,
} as const;

const HOUR = 60 * 60;

@Injectable()
export class OtpRateLimiter {
  private readonly logger = new Logger(OtpRateLimiter.name);

  constructor(@Inject(REDIS) private readonly redis: RedisClient) {}

  async reserve(
    purpose: CodePurpose,
    email: string,
    kind: 'first' | 'resend' | 'request',
  ): Promise<void> {
    const prefix = `docura:v1:ratelimit:otp:${purpose}:${email}`;
    const keys = {
      cooldown: `${prefix}:cooldown`,
      hourly: `${prefix}:hourly`,
      resends: `${prefix}:resends`,
    };

    try {
      const [hourly, resends] = await Promise.all([
        this.redis.get(keys.hourly),
        this.redis.get(keys.resends),
      ]);
      const effectiveKind: 'first' | 'resend' =
        kind === 'request' ? (resends === null ? 'first' : 'resend') : kind;

      if (Number(hourly ?? 0) >= OTP_LIMITS.MAX_CODES_PER_HOUR) {
        throw AuthErrors.hourlyLimitReached(
          await this.secondsLeft(keys.hourly),
        );
      }
      if (
        effectiveKind === 'resend' &&
        Number(resends ?? 0) >= OTP_LIMITS.MAX_RESENDS_PER_CODE
      ) {
        throw AuthErrors.resendLimitReached(
          await this.secondsLeft(keys.resends),
        );
      }

      const gate = await this.redis.set(keys.cooldown, '1', {
        condition: 'NX',
        expiration: { type: 'EX', value: OTP_LIMITS.COOLDOWN_SECONDS },
      });
      if (gate !== 'OK') {
        throw AuthErrors.resendTooSoon(await this.secondsLeft(keys.cooldown));
      }

      const counters = this.redis
        .multi()
        .incr(keys.hourly)
        .expire(keys.hourly, HOUR, 'NX');
      if (effectiveKind === 'first') {
        counters.set(keys.resends, '0', {
          expiration: { type: 'EX', value: HOUR },
        });
      } else {
        counters.incr(keys.resends).expire(keys.resends, HOUR, 'NX');
      }
      await counters.exec();
    } catch (error) {
      if (error instanceof HttpException) throw error;
      this.logger.error(
        `rate limiter unavailable: ${error instanceof Error ? error.message : String(error)}`,
      );
      throw AuthErrors.temporarilyUnavailable();
    }
  }

  private async secondsLeft(key: string): Promise<number> {
    const ttl = await this.redis.ttl(key);
    return ttl > 0 ? ttl : 1;
  }
}
