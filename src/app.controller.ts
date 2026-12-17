import {
  Controller,
  Get,
  Header,
  HttpStatus,
  Inject,
  Logger,
} from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { AppException } from './common/errors/app.exception';
import { type Database, InjectDb } from './database/database.module';
import { Public } from './modules/auth/auth.guards';
import { REDIS, type RedisClient } from './redis/redis.module';

type Status = 'up' | 'down';

@Controller('api')
export class AppController {
  private readonly logger = new Logger(AppController.name);

  constructor(
    @InjectDb() private readonly db: Database,
    @Inject(REDIS) private readonly redis: RedisClient,
  ) {}

  /** Liveness and readiness for deploys and uptime checks: PostgreSQL and Redis. */
  @Public()
  @Get('health')
  @Header('Cache-Control', 'no-store')
  async health() {
    const [database, redis] = await Promise.all([
      this.check('PostgreSQL', () => this.db.execute(sql`select 1`)),
      this.check('Redis', () => this.redis.ping()),
    ]);
    if (database === 'down' || redis === 'down') {
      throw new AppException(
        HttpStatus.SERVICE_UNAVAILABLE,
        'SERVICE_UNAVAILABLE',
        'DOCURA is not ready to serve requests.',
        { details: { database, redis } },
      );
    }
    return { status: 'ok', database, redis };
  }

  private async check(
    name: string,
    probe: () => Promise<unknown>,
  ): Promise<Status> {
    try {
      await probe();
      return 'up';
    } catch (error) {
      this.logger.warn(
        `${name} health check failed: ${error instanceof Error ? error.message : String(error)}`,
      );
      return 'down';
    }
  }
}
