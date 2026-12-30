import {
  Injectable,
  Logger,
  type OnModuleDestroy,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Redis } from 'ioredis';
import type { Env } from './config/env.schema.js';
import { PrismaService } from './prisma/prisma.service.js';

const HEALTH_CHECK_TIMEOUT_MS = 2_000;

export type DependencyHealthStatus = 'up' | 'down';

export interface HealthCheckResponse {
  status: 'ok' | 'degraded';
  timestamp: string;
  checks: {
    postgres: DependencyHealthStatus;
    redis: DependencyHealthStatus;
  };
}

@Injectable()
export class AppService implements OnModuleDestroy {
  private readonly logger = new Logger(AppService.name);
  private readonly redis: Redis;
  private connectPromise: Promise<void> | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService<Env, true>,
  ) {
    this.redis = new Redis({
      host: this.config.get('REDIS_HOST', { infer: true }),
      port: this.config.get('REDIS_PORT', { infer: true }),
      lazyConnect: true,
      connectTimeout: HEALTH_CHECK_TIMEOUT_MS,
      commandTimeout: HEALTH_CHECK_TIMEOUT_MS,
      maxRetriesPerRequest: 1,
      enableOfflineQueue: false,
    });
    this.redis.on('error', () => {
      // Handled per-probe in checkRedis(); prevents unhandled ioredis error events.
    });
  }

  async onModuleDestroy(): Promise<void> {
    if (this.redis.status === 'ready') {
      await this.redis.quit().catch(() => {
        this.redis.disconnect();
      });
      return;
    }

    this.redis.disconnect();
  }

  private async withTimeout<T>(
    promise: Promise<T>,
    timeoutMs: number,
  ): Promise<T> {
    let timer: NodeJS.Timeout | undefined;
    try {
      return await Promise.race([
        promise,
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            reject(new Error(`Health check timed out after ${timeoutMs}ms`));
          }, timeoutMs);
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  private async ensureRedisConnected(): Promise<void> {
    if (this.redis.status === 'wait' || this.redis.status === 'end') {
      this.connectPromise ??= this.redis.connect().finally(() => {
        this.connectPromise = null;
      });
      await this.connectPromise;
    }
  }

  private async checkPostgres(): Promise<DependencyHealthStatus> {
    try {
      await this.withTimeout(
        this.prisma.$queryRaw`SELECT 1`,
        HEALTH_CHECK_TIMEOUT_MS,
      );
      return 'up';
    } catch (error) {
      this.logger.warn(
        `Postgres health check failed: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      return 'down';
    }
  }

  private async checkRedis(): Promise<DependencyHealthStatus> {
    try {
      const pong = await this.withTimeout(
        (async () => {
          await this.ensureRedisConnected();
          return this.redis.ping();
        })(),
        HEALTH_CHECK_TIMEOUT_MS,
      );
      return pong === 'PONG' ? 'up' : 'down';
    } catch (error) {
      this.logger.warn(
        `Redis health check failed: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      return 'down';
    }
  }

  async checkHealth(): Promise<HealthCheckResponse> {
    const [postgres, redis] = await Promise.all([
      this.checkPostgres(),
      this.checkRedis(),
    ]);

    const healthy = postgres === 'up' && redis === 'up';
    const payload: HealthCheckResponse = {
      status: healthy ? 'ok' : 'degraded',
      timestamp: new Date().toISOString(),
      checks: {
        postgres,
        redis,
      },
    };

    if (!healthy) {
      throw new ServiceUnavailableException(payload);
    }

    return payload;
  }
}
