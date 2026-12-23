import { Global, Inject, Injectable, Logger, Module } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { describeError } from '../errors/describe-error';
import { REDIS, type RedisClient } from '../../redis/redis.module';
import { currentCorrelationId } from './correlation-id';

export interface DomainEvent<
  TName extends string = string,
  TPayload = unknown,
> {
  readonly eventId: string;
  /** Past tense: something that already happened (§10.B.1). */
  readonly name: TName;
  readonly occurredAt: string;
  /** Links the event to the request that caused it. Safe to log. */
  readonly correlationId: string;
  readonly payload: TPayload;
}

export function createEvent<TName extends string, TPayload>(
  name: TName,
  payload: TPayload,
): DomainEvent<TName, TPayload> {
  const eventId = randomUUID();
  return {
    eventId,
    name,
    occurredAt: new Date().toISOString(),
    correlationId: currentCorrelationId() ?? eventId,
    payload,
  };
}

export interface SubscribeOptions {
  maxAttempts?: number;
  baseDelayMs?: number;
}

interface Subscription {
  consumer: string;
  handle: (event: DomainEvent) => Promise<void>;
  maxAttempts: number;
  baseDelayMs: number;
}

const HANDLED_TTL_SECONDS = 7 * 24 * 60 * 60;
/**
 * While a consumer is working, its claim on the event is short. If the app stops before
 * the work is done, the claim ends and the outbox can deliver the event again.
 */
const WORKING_TTL_SECONDS = 4 * 60;
export const DEAD_LETTER_KEY = 'docura:v1:events:dead-letter';

/**
 * In-process domain event bus (the §2.2 starting point; work that must survive restarts
 * can move to BullMQ later without changing publishers or consumers).
 * - publish() never throws and never waits, so a failing consumer can't break or roll back
 *   the request that published the event.
 * - Each consumer is retried with exponential backoff, then dead-lettered to a Redis list
 *   (`docura:v1:events:dead-letter`) instead of being dropped silently.
 * - Idempotent: a consumer that handled an eventId skips it the next time (Redis SET NX).
 * - Events that must survive a restart are saved with OutboxService (outbox.ts), which
 *   delivers them through publishAndWait().
 * - Logs the event name, eventId and correlationId only, never payloads (they hold emails
 *   and codes).
 */
@Injectable()
export class EventBus {
  private readonly logger = new Logger(EventBus.name);
  private readonly subscriptions = new Map<string, Subscription[]>();

  constructor(@Inject(REDIS) private readonly redis: RedisClient) {}

  subscribe<E extends DomainEvent>(
    name: E['name'],
    consumer: string,
    handle: (event: E) => Promise<void>,
    options: SubscribeOptions = {},
  ): void {
    const list = this.subscriptions.get(name) ?? [];
    list.push({
      consumer,
      handle: handle as (event: DomainEvent) => Promise<void>,
      maxAttempts: options.maxAttempts ?? 4,
      baseDelayMs: options.baseDelayMs ?? 2_000,
    });
    this.subscriptions.set(name, list);
  }

  publish(event: DomainEvent): void {
    this.logger.log(`${event.name} published ${describe(event)}`);
    for (const subscription of this.subscriptions.get(event.name) ?? []) {
      setImmediate(() => void this.deliver(event, subscription));
    }
  }

  /** Like publish(), but resolves when every consumer is done with the event. Never throws. */
  async publishAndWait(event: DomainEvent): Promise<void> {
    this.logger.log(`${event.name} published ${describe(event)}`);
    await Promise.all(
      (this.subscriptions.get(event.name) ?? []).map((subscription) =>
        this.deliver(event, subscription),
      ),
    );
  }

  private async deliver(event: DomainEvent, sub: Subscription): Promise<void> {
    const tag = `${event.name} -> ${sub.consumer} ${describe(event)}`;
    const handledKey = `docura:v1:events:handled:${sub.consumer}:${event.eventId}`;
    if (!(await this.claim(handledKey))) {
      this.logger.debug(`${tag} skipped: already handled`);
      return;
    }

    for (let attempt = 1; attempt <= sub.maxAttempts; attempt++) {
      try {
        await sub.handle(event);
        this.logger.log(`${tag} handled`);
        await this.markHandled(handledKey);
        return;
      } catch (error) {
        this.logger.warn(
          `${tag} attempt ${attempt}/${sub.maxAttempts} failed: ${describeError(error)}`,
        );
        if (attempt < sub.maxAttempts) {
          await sleep(sub.baseDelayMs * 2 ** (attempt - 1));
        }
      }
    }

    this.logger.error(`${tag} dead-lettered after ${sub.maxAttempts} attempts`);
    try {
      await this.redis.rPush(
        DEAD_LETTER_KEY,
        JSON.stringify({
          eventId: event.eventId,
          name: event.name,
          consumer: sub.consumer,
          correlationId: event.correlationId,
          occurredAt: event.occurredAt,
          failedAt: new Date().toISOString(),
        }),
      );
      await this.redis.del(handledKey); // lets a manual replay handle it again
    } catch (error) {
      this.logger.error(
        `${tag} could not be written to the dead-letter list: ${describeError(error)}`,
      );
    }
  }

  /** Keeps the claim for a week, so the same event is not handled twice. */
  private async markHandled(key: string): Promise<void> {
    try {
      await this.redis.set(key, '1', {
        expiration: { type: 'EX', value: HANDLED_TTL_SECONDS },
      });
    } catch (error) {
      this.logger.warn(
        `could not remember a handled event (${describeError(error)})`,
      );
    }
  }

  /** True the first time a consumer sees this event. If Redis is down, handle it anyway. */
  private async claim(key: string): Promise<boolean> {
    try {
      const result = await this.redis.set(key, '1', {
        condition: 'NX',
        expiration: { type: 'EX', value: WORKING_TTL_SECONDS },
      });
      return result === 'OK';
    } catch (error) {
      this.logger.warn(
        `idempotency check unavailable (${describeError(error)}); handling anyway`,
      );
      return true;
    }
  }
}

function describe(event: DomainEvent): string {
  return `(eventId=${event.eventId}, correlationId=${event.correlationId})`;
}

@Global()
@Module({ providers: [EventBus], exports: [EventBus] })
export class EventsModule {}
