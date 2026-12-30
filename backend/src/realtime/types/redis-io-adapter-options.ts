import type { RedisConnectionConfig } from '../../config/redis-config.js';

export interface RedisIoAdapterOptions {
  corsOrigins: string[];
  redis: RedisConnectionConfig;
  keyPrefix?: string;
  connectTimeoutMs?: number;
}
