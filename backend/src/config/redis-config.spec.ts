import type { ConfigService } from '@nestjs/config';
import { describe, expect, it } from 'vitest';
import type { Env } from './env.schema.js';
import { getRedisConnectionConfig, parseRedisUrl } from './redis-config.js';

function createMockConfig(
  values: Partial<Pick<Env, 'REDIS_URL' | 'REDIS_HOST' | 'REDIS_PORT'>>,
): ConfigService<Env, true> {
  return {
    get: <K extends keyof Env>(key: K) =>
      values[key as keyof typeof values] as Env[K],
  } as unknown as ConfigService<Env, true>;
}

describe('parseRedisUrl', () => {
  it('parses basic redis:// URLs and defaults port to 6379', () => {
    expect(parseRedisUrl('redis://redis.internal')).toEqual({
      host: 'redis.internal',
      port: 6379,
    });

    expect(parseRedisUrl('redis://redis.internal:6380')).toEqual({
      host: 'redis.internal',
      port: 6380,
    });
  });

  it('extracts decoded username, password, db index, and family', () => {
    expect(
      parseRedisUrl(
        'redis://default:p%40ss%3Aword@redis-123.redis-cloud.com:12345/2?family=0',
      ),
    ).toEqual({
      host: 'redis-123.redis-cloud.com',
      port: 12345,
      username: 'default',
      password: 'p@ss:word',
      db: 2,
      family: 0,
    });
  });

  it('supports password-only redis:// URLs without setting an empty username', () => {
    expect(parseRedisUrl('redis://:secret123@redis.example.com:6379')).toEqual({
      host: 'redis.example.com',
      port: 6379,
      password: 'secret123',
    });
  });

  it('enables TLS with SNI servername for rediss:// hostnames and empty tls for IP literals', () => {
    expect(
      parseRedisUrl('rediss://default:secret@red-123.render.com:6379'),
    ).toEqual({
      host: 'red-123.render.com',
      port: 6379,
      username: 'default',
      password: 'secret',
      tls: { servername: 'red-123.render.com' },
    });

    expect(parseRedisUrl('rediss://127.0.0.1:6380')).toEqual({
      host: '127.0.0.1',
      port: 6380,
      tls: {},
    });

    expect(parseRedisUrl('rediss://[::1]:6380')).toEqual({
      host: '::1',
      port: 6380,
      tls: {},
    });
  });

  it('rejects invalid schemes, missing hosts, bad ports, db indexes, family values, and bad encoding', () => {
    expect(() => parseRedisUrl('not-a-url')).toThrow(/REDIS_URL/);
    expect(() => parseRedisUrl('http://localhost:6379')).toThrow(
      /redis:\/\/ or rediss:\/\//,
    );
    expect(() => parseRedisUrl('redis://')).toThrow(/hostname/);
    expect(() => parseRedisUrl('redis://localhost:0')).toThrow(/port/);
    expect(() => parseRedisUrl('redis://localhost:6379/not-a-db')).toThrow(
      /database index/,
    );
    expect(() => parseRedisUrl('redis://localhost:6379?family=9')).toThrow(
      /family/,
    );
    expect(() => parseRedisUrl('redis://default:%ZZ@localhost:6379')).toThrow(
      /percent-encoding/,
    );
  });
});

describe('getRedisConnectionConfig', () => {
  it('prefers REDIS_URL over REDIS_HOST and REDIS_PORT when configured', () => {
    const config = createMockConfig({
      REDIS_URL: 'rediss://default:pass@cloud.redis.dev:16379/1',
      REDIS_HOST: 'localhost',
      REDIS_PORT: 6379,
    });

    expect(getRedisConnectionConfig(config)).toEqual({
      host: 'cloud.redis.dev',
      port: 16379,
      username: 'default',
      password: 'pass',
      db: 1,
      tls: { servername: 'cloud.redis.dev' },
    });
  });

  it('falls back to REDIS_HOST and REDIS_PORT when REDIS_URL is not set', () => {
    const config = createMockConfig({
      REDIS_URL: undefined,
      REDIS_HOST: 'localhost',
      REDIS_PORT: 6379,
    });

    expect(getRedisConnectionConfig(config)).toEqual({
      host: 'localhost',
      port: 6379,
    });
  });
});
