export interface RedisIoAdapterOptions {
  corsOrigins: string[];
  redisHost: string;
  redisPort: number;
  keyPrefix?: string;
  connectTimeoutMs?: number;
}
