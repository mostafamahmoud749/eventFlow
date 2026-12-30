import { Injectable, Logger, type OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { ThrottlerStorage } from '@nestjs/throttler';
import type { ThrottlerStorageRecord } from '@nestjs/throttler/dist/throttler-storage-record.interface.js';
import { Redis } from 'ioredis';
import type { Env } from '../../config/env.schema.js';

const REDIS_THROTTLE_TIMEOUT_MS = 1_000;
const THROTTLE_KEY_PREFIX = 'eventflow:throttle';

// Atomic fixed-window counter + optional block window in Redis.
// Returns { totalHits, timeToExpireMs, isBlocked (0|1), timeToBlockExpireMs }.
const INCREMENT_SCRIPT = `
local hitKey = KEYS[1]
local blockKey = KEYS[2]
local ttl = tonumber(ARGV[1])
local limit = tonumber(ARGV[2])
local blockDuration = tonumber(ARGV[3])

local blockTtl = redis.call('PTTL', blockKey)
if blockTtl > 0 then
  return { limit + 1, blockTtl, 1, blockTtl }
end

local totalHits = redis.call('INCR', hitKey)
if totalHits == 1 then
  redis.call('PEXPIRE', hitKey, ttl)
end

local timeToExpire = redis.call('PTTL', hitKey)
if timeToExpire < 0 then
  redis.call('PEXPIRE', hitKey, ttl)
  timeToExpire = ttl
end

if totalHits > limit then
  local effectiveBlock = blockDuration > 0 and blockDuration or timeToExpire
  redis.call('SET', blockKey, '1', 'PX', effectiveBlock)
  redis.call('DEL', hitKey)
  return { totalHits, effectiveBlock, 1, effectiveBlock }
end

return { totalHits, timeToExpire, 0, 0 }
`;

@Injectable()
export class RedisThrottlerStorage
  implements ThrottlerStorage, OnModuleDestroy
{
  private readonly logger = new Logger(RedisThrottlerStorage.name);
  private readonly redis: Redis;
  private connectPromise: Promise<void> | null = null;

  constructor(private readonly config: ConfigService<Env, true>) {
    this.redis = new Redis({
      host: this.config.get('REDIS_HOST', { infer: true }),
      port: this.config.get('REDIS_PORT', { infer: true }),
      lazyConnect: true,
      connectTimeout: REDIS_THROTTLE_TIMEOUT_MS,
      commandTimeout: REDIS_THROTTLE_TIMEOUT_MS,
      maxRetriesPerRequest: 1,
      enableOfflineQueue: false,
    });
    this.redis.on('error', () => {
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

  private async ensureConnected(): Promise<void> {
    if (this.redis.status === 'wait' || this.redis.status === 'end') {
      this.connectPromise ??= this.redis.connect().finally(() => {
        this.connectPromise = null;
      });
      await this.connectPromise;
    }
  }

  async increment(
    key: string,
    ttl: number,
    limit: number,
    blockDuration: number,
    throttlerName: string,
  ): Promise<ThrottlerStorageRecord> {
    const hitKey = `${THROTTLE_KEY_PREFIX}:${throttlerName}:${key}`;
    const blockKey = `${hitKey}:blocked`;

    try {
      await this.ensureConnected();
      const raw = (await this.redis.eval(
        INCREMENT_SCRIPT,
        2,
        hitKey,
        blockKey,
        ttl,
        limit,
        blockDuration,
      )) as [number, number, number, number];

      const [totalHits, timeToExpireMs, blockedFlag, timeToBlockExpireMs] = raw;

      return {
        totalHits: Number(totalHits),
        timeToExpire: Math.max(0, Math.ceil(Number(timeToExpireMs) / 1000)),
        isBlocked: Number(blockedFlag) === 1,
        timeToBlockExpire: Math.max(
          0,
          Math.ceil(Number(timeToBlockExpireMs) / 1000),
        ),
      };
    } catch (error) {
      this.logger.warn(
        `Redis rate-limit check failed (failing open): ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      return {
        totalHits: 1,
        timeToExpire: Math.ceil(ttl / 1000),
        isBlocked: false,
        timeToBlockExpire: 0,
      };
    }
  }
}
