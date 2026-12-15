/**
 * In-memory stand-in for the node-redis client.
 * Supports the Redis commands used by DOCURA tests.
 * Keys expire like in Redis.
 */
type Entry = {
  value: string;
  expiresAt?: number;
};

type SetOptions = {
  condition?: string;
  expiration?: {
    type: string;
    value: number;
  };
};

type EvalOptions = {
  keys: string[];
  arguments: string[];
};

export class FakeRedis {
  isOpen = true;
  failing = false;

  readonly store = new Map<string, Entry>();
  readonly lists = new Map<string, string[]>();

  /** Like a real client, commands reject (not throw) while Redis is down. */
  private ready(): Promise<void> {
    return this.failing
      ? Promise.reject(new Error('The client is offline'))
      : Promise.resolve();
  }

  private live(key: string): Entry | undefined {
    const entry = this.store.get(key);

    if (entry?.expiresAt !== undefined && entry.expiresAt <= Date.now()) {
      this.store.delete(key);
      return undefined;
    }

    return entry;
  }

  async get(key: string): Promise<string | null> {
    await this.ready();
    return this.live(key)?.value ?? null;
  }

  async set(
    key: string,
    value: string,
    options?: SetOptions,
  ): Promise<string | null> {
    await this.ready();

    if (options?.condition === 'NX' && this.live(key)) {
      return null;
    }

    this.store.set(key, {
      value: String(value),
      expiresAt: options?.expiration
        ? Date.now() + options.expiration.value * 1000
        : undefined,
    });

    return 'OK';
  }

  async incr(key: string): Promise<number> {
    await this.ready();

    const entry = this.live(key);
    const next = Number(entry?.value ?? 0) + 1;

    this.store.set(key, {
      value: String(next),
      expiresAt: entry?.expiresAt,
    });

    return next;
  }

  async expire(key: string, seconds: number, mode?: string): Promise<number> {
    await this.ready();

    const entry = this.live(key);

    if (!entry || (mode === 'NX' && entry.expiresAt !== undefined)) {
      return 0;
    }

    entry.expiresAt = Date.now() + seconds * 1000;
    return 1;
  }

  async ttl(key: string): Promise<number> {
    await this.ready();

    const entry = this.live(key);

    if (!entry) return -2;
    if (entry.expiresAt === undefined) return -1;

    return Math.ceil((entry.expiresAt - Date.now()) / 1000);
  }

  async del(key: string | string[]): Promise<number> {
    await this.ready();

    const keys = Array.isArray(key) ? key : [key];
    let deleted = 0;

    for (const item of keys) {
      if (this.store.delete(item)) {
        deleted++;
      }
    }

    return deleted;
  }

  async rPush(key: string, value: string): Promise<number> {
    await this.ready();

    const list = this.lists.get(key) ?? [];
    list.push(value);
    this.lists.set(key, list);

    return list.length;
  }

  async eval(_script: string, options: EvalOptions): Promise<number[]> {
    await this.ready();

    const [attemptsKey, lockKey] = options.keys;
    const [windowSeconds, maxAttempts, lockSeconds] =
      options.arguments.map(Number);

    if (!attemptsKey || !lockKey) {
      throw new Error('Invalid login limiter keys');
    }

    // Match the atomic Redis script used by LoginRateLimiter.
    const lockTtl = await this.ttl(lockKey);

    if (lockTtl > 0) {
      return [0, lockTtl];
    }

    const current = this.live(attemptsKey);
    const attempts = Number(current?.value ?? 0) + 1;

    this.store.set(attemptsKey, {
      value: String(attempts),
      expiresAt: current?.expiresAt ?? Date.now() + windowSeconds * 1000,
    });

    if (attempts >= maxAttempts) {
      this.store.set(lockKey, {
        value: '1',
        expiresAt: Date.now() + lockSeconds * 1000,
      });

      this.store.delete(attemptsKey);

      return [attempts, lockSeconds];
    }

    return [attempts, 0];
  }

  multi() {
    const queued: Array<() => Promise<unknown>> = [];

    const chain = {
      incr: (key: string) => {
        queued.push(() => this.incr(key));
        return chain;
      },

      expire: (key: string, seconds: number, mode?: string) => {
        queued.push(() => this.expire(key, seconds, mode));
        return chain;
      },

      set: (key: string, value: string, options?: SetOptions) => {
        queued.push(() => this.set(key, value, options));
        return chain;
      },

      exec: async () => {
        await this.ready();

        const results: unknown[] = [];

        for (const run of queued) {
          results.push(await run());
        }

        return results;
      },
    };

    return chain;
  }

  async ping(): Promise<string> {
    await this.ready();
    return 'PONG';
  }

  close(): Promise<void> {
    this.isOpen = false;
    return Promise.resolve();
  }

  /** Make the 60-second resend cooldown pass at once. */
  passCooldown(email: string, purpose = 'email_verification'): void {
    this.store.delete(`docura:v1:ratelimit:otp:${purpose}:${email}:cooldown`);
  }

  /** Seconds left before a key expires. */
  secondsLeft(key: string): number | undefined {
    const expiresAt = this.live(key)?.expiresAt;

    if (expiresAt === undefined) {
      return undefined;
    }

    return Math.ceil((expiresAt - Date.now()) / 1000);
  }
}
