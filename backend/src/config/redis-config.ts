import { isIP } from 'node:net';
import type { ConfigService } from '@nestjs/config';
import type { RedisOptions } from 'ioredis';
import type { Env } from './env.schema.js';

export type RedisConnectionConfig = Pick<
  RedisOptions,
  'host' | 'port' | 'username' | 'password' | 'db' | 'tls' | 'family'
>;

function decodeUrlComponentSafe(value: string, fieldName: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    throw new Error(
      `REDIS_URL contains invalid percent-encoding in ${fieldName}`,
    );
  }
}

/**
 * Parses a `redis://` or `rediss://` connection URL into ioredis / BullMQ
 * connection options, supporting auth credentials, DB index, IP family, and TLS.
 */
export function parseRedisUrl(rawUrl: string): RedisConnectionConfig {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error('REDIS_URL must be a valid redis:// or rediss:// URL');
  }

  if (parsed.protocol !== 'redis:' && parsed.protocol !== 'rediss:') {
    throw new Error('REDIS_URL must start with redis:// or rediss://');
  }

  const host = parsed.hostname.replace(/^\[|\]$/g, '');
  if (!host) {
    throw new Error('REDIS_URL must include a hostname');
  }

  let port = 6379;
  if (parsed.port !== '') {
    const parsedPort = Number(parsed.port);
    if (!Number.isInteger(parsedPort) || parsedPort < 1 || parsedPort > 65535) {
      throw new Error('REDIS_URL port must be an integer between 1 and 65535');
    }
    port = parsedPort;
  }

  const config: RedisConnectionConfig = { host, port };

  if (parsed.username !== '') {
    config.username = decodeUrlComponentSafe(parsed.username, 'username');
  }

  if (parsed.password !== '') {
    config.password = decodeUrlComponentSafe(parsed.password, 'password');
  }

  if (parsed.pathname && parsed.pathname !== '/') {
    const rawDb = parsed.pathname.slice(1);
    if (!/^\d+$/.test(rawDb)) {
      throw new Error(
        'REDIS_URL database index must be a non-negative integer',
      );
    }
    config.db = Number(rawDb);
  }

  const rawFamily = parsed.searchParams.get('family');
  if (rawFamily !== null && rawFamily !== '') {
    if (rawFamily !== '0' && rawFamily !== '4' && rawFamily !== '6') {
      throw new Error('REDIS_URL family parameter must be 0, 4, or 6');
    }
    config.family = Number(rawFamily);
  }

  if (parsed.protocol === 'rediss:') {
    config.tls = isIP(host) === 0 ? { servername: host } : {};
  }

  return config;
}

/**
 * Resolves Redis connection options from `REDIS_URL` when set, falling back
 * to `REDIS_HOST` and `REDIS_PORT` for local development and tests.
 */
export function getRedisConnectionConfig(
  config: ConfigService<Env, true>,
): RedisConnectionConfig {
  const redisUrl = config.get('REDIS_URL', { infer: true });
  if (redisUrl) {
    return parseRedisUrl(redisUrl);
  }

  return {
    host: config.get('REDIS_HOST', { infer: true }),
    port: config.get('REDIS_PORT', { infer: true }),
  };
}
