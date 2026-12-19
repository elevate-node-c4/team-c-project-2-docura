import { Inject, Injectable, OnModuleInit } from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import { EventBus } from '../../common/events/event-bus';
import { REDIS, type RedisClient } from '../../redis/redis.module';

const catalogEvents = [
  'doctor.created',
  'doctor.updated',
  'doctor.verified',
  'doctor.deactivated',
  'doctor.rating_changed',
  'doctor.activity_changed',
  'clinic.updated',
  'appointment.completed',
  'doctor_clinic.updated',
  'specialty.updated',
  'article.published',
  'article.updated',
  'article.unpublished',
] as const;
const PREFIX = 'docura:v1:catalog';
const EPOCH_KEY = `${PREFIX}:epoch`;

@Injectable()
export class CatalogCache implements OnModuleInit {
  private readonly loading = new Map<string, Promise<unknown>>();

  constructor(
    @Inject(REDIS) private readonly redis: RedisClient,
    private readonly events: EventBus,
  ) {}

  onModuleInit() {
    for (const name of catalogEvents) {
      this.events.subscribe(name, CatalogCache.name, () => this.invalidate());
    }
  }

  async invalidate(): Promise<void> {
    // Changing the generation also isolates in-flight fills from stale data.
    await this.redis.set(EPOCH_KEY, randomUUID(), {
      expiration: { type: 'EX', value: 86400 },
    });
  }

  async read<T>(
    section: 'home' | 'suggestions' | 'doctor-profile',
    query: string,
    load: () => Promise<T>,
  ): Promise<T> {
    const digest = createHash('sha256').update(query).digest('hex');
    let key: string;
    try {
      const epoch = (await this.redis.get(EPOCH_KEY)) ?? 'initial';
      key = `${PREFIX}:${epoch}:${section}:${digest}`;
      const cached = await this.redis.get(key);
      if (cached !== null) return JSON.parse(cached) as T;
    } catch {
      return load();
    }

    const pending = this.loading.get(key);
    if (pending) return pending as Promise<T>;

    const refresh = (async () => {
      const value = await load();
      const baseTtl = section === 'home' ? 45 : 30;
      const ttl = baseTtl + Math.floor(Math.random() * 10);
      try {
        await this.redis.set(key, JSON.stringify(value), {
          expiration: { type: 'EX', value: ttl },
        });
      } catch {
        // PostgreSQL remains available if Redis is down.
      }
      return value;
    })();

    this.loading.set(key, refresh);
    try {
      return await refresh;
    } finally {
      this.loading.delete(key);
    }
  }
}
