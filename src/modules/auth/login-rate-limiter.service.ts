
import { Inject, Injectable, Logger } from '@nestjs/common';
import { REDIS, type RedisClient } from '../../redis/redis.module';
import { AuthErrors } from './auth.errors';

const MAX_ATTEMPTS = 10;
const WINDOW_SECONDS = 15 * 60;
const LOCK_SECONDS = 15 * 60;

const RECORD_FAILURE_SCRIPT = `
local lockTtl = redis.call('TTL', KEYS[2])
if lockTtl > 0 then
  return {0, lockTtl}
end

local attempts = redis.call('INCR', KEYS[1])

if attempts == 1 then
  redis.call('EXPIRE', KEYS[1], ARGV[1])
end

if attempts >= tonumber(ARGV[2]) then
  redis.call('SET', KEYS[2], '1', 'EX', ARGV[3])
  redis.call('DEL', KEYS[1])
  return {attempts, tonumber(ARGV[3])}
end

return {attempts, 0}
`;

@Injectable()
export class LoginRateLimiter {
  private readonly logger = new Logger(LoginRateLimiter.name);

  constructor(
    @Inject(REDIS) private readonly redis: RedisClient,
  ) {}

  private keys(email: string): [string, string] {
    const normalizedEmail = email.trim().toLowerCase();
    const base = `docura:v1:auth:login:${normalizedEmail}`;

    return [`${base}:attempts`, `${base}:lock`];
  }

  async assertNotLocked(email: string): Promise<void> {
    try {
      const [, lockKey] = this.keys(email);
      const ttl = await this.redis.ttl(lockKey);

      if (ttl > 0) {
        throw AuthErrors.loginLocked(ttl);
      }
    } catch (error) {
      if (error instanceof Error && error.name === 'AppException') {
        throw error;
      }

      if (
        typeof error === 'object' &&
        error !== null &&
        'getStatus' in error
      ) {
        throw error;
      }

      this.logger.error('Could not check login lockout status', error);
      throw AuthErrors.temporarilyUnavailable();
    }
  }

  async recordFailure(email: string): Promise<void> {
    try {
      const [attemptsKey, lockKey] = this.keys(email);

      const result = await this.redis.eval(RECORD_FAILURE_SCRIPT, {
        keys: [attemptsKey, lockKey],
        arguments: [
          String(WINDOW_SECONDS),
          String(MAX_ATTEMPTS),
          String(LOCK_SECONDS),
        ],
      });

      const values = result as number[];
      const retryAfter = Number(values?.[1] ?? 0);

      if (retryAfter > 0) {
        throw AuthErrors.loginLocked(retryAfter);
      }
    } catch (error) {
      if (
        typeof error === 'object' &&
        error !== null &&
        'getStatus' in error
      ) {
        throw error;
      }

      this.logger.error('Could not record failed login attempt', error);
      throw AuthErrors.temporarilyUnavailable();
    }
  }

  async reset(email: string): Promise<void> {
    try {
      const [attemptsKey, lockKey] = this.keys(email);
      await this.redis.del([attemptsKey, lockKey]);
    } catch (error) {
      this.logger.error('Could not reset login attempts', error);
      throw AuthErrors.temporarilyUnavailable();
    }
  }
}
