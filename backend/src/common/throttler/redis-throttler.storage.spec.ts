import { ConfigService } from '@nestjs/config';
import { Test, type TestingModule } from '@nestjs/testing';
import { RedisThrottlerStorage } from './redis-throttler.storage.js';

const { mockRedisInstance, mockRedisCtor } = vi.hoisted(() => {
  const instance = {
    status: 'wait' as string,
    connect: vi.fn<() => Promise<void>>(),
    eval: vi.fn<(...args: unknown[]) => Promise<unknown>>(),
    quit: vi.fn<() => Promise<string>>(),
    disconnect: vi.fn<() => void>(),
    on: vi.fn(),
  };
  return {
    mockRedisInstance: instance,
    mockRedisCtor: vi.fn(function () {
      return instance;
    }),
  };
});

vi.mock('ioredis', () => ({
  Redis: mockRedisCtor,
}));

describe('RedisThrottlerStorage', () => {
  let storage: RedisThrottlerStorage;

  beforeEach(async () => {
    vi.clearAllMocks();
    mockRedisInstance.status = 'wait';
    mockRedisInstance.connect.mockImplementation(() => {
      mockRedisInstance.status = 'ready';
      return Promise.resolve();
    });
    mockRedisInstance.quit.mockResolvedValue('OK');

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        RedisThrottlerStorage,
        {
          provide: ConfigService,
          useValue: {
            get: vi.fn((key: string) => {
              if (key === 'REDIS_URL') return undefined;
              if (key === 'REDIS_HOST') return 'localhost';
              if (key === 'REDIS_PORT') return 6379;
              return undefined;
            }),
          },
        },
      ],
    }).compile();

    storage = module.get(RedisThrottlerStorage);
  });

  it('increments atomically via Redis Lua script and converts TTLs from ms to seconds', async () => {
    mockRedisInstance.eval.mockResolvedValueOnce([2, 45_200, 0, 0]);

    const result = await storage.increment(
      'client-hash',
      60_000,
      10,
      60_000,
      'default',
    );

    expect(mockRedisInstance.connect).toHaveBeenCalledTimes(1);
    expect(mockRedisInstance.eval).toHaveBeenCalledWith(
      expect.stringContaining('PTTL'),
      2,
      'eventflow:throttle:default:client-hash',
      'eventflow:throttle:default:client-hash:blocked',
      60_000,
      10,
      60_000,
    );
    expect(result).toEqual({
      totalHits: 2,
      timeToExpire: 46,
      isBlocked: false,
      timeToBlockExpire: 0,
    });
  });

  it('returns isBlocked=true with Retry-After seconds when limit is exceeded', async () => {
    mockRedisInstance.eval.mockResolvedValueOnce([6, 59_100, 1, 59_100]);

    const result = await storage.increment(
      'client-hash',
      60_000,
      5,
      60_000,
      'default',
    );

    expect(result).toEqual({
      totalHits: 6,
      timeToExpire: 60,
      isBlocked: true,
      timeToBlockExpire: 60,
    });
  });

  it('fails open when Redis is unreachable', async () => {
    mockRedisInstance.connect.mockRejectedValueOnce(
      new Error('ECONNREFUSED 127.0.0.1:6379'),
    );

    const result = await storage.increment(
      'client-hash',
      60_000,
      5,
      60_000,
      'default',
    );

    expect(result).toEqual({
      totalHits: 1,
      timeToExpire: 60,
      isBlocked: false,
      timeToBlockExpire: 0,
    });
  });

  it('quits cleanly when ready and disconnects otherwise on destroy', async () => {
    mockRedisInstance.status = 'wait';
    await storage.onModuleDestroy();
    expect(mockRedisInstance.disconnect).toHaveBeenCalledTimes(1);
    expect(mockRedisInstance.quit).not.toHaveBeenCalled();

    mockRedisInstance.status = 'ready';
    await storage.onModuleDestroy();
    expect(mockRedisInstance.quit).toHaveBeenCalledTimes(1);
  });

  it('passes parsed REDIS_URL auth and TLS options to ioredis when REDIS_URL is set', async () => {
    mockRedisCtor.mockClear();

    await Test.createTestingModule({
      providers: [
        RedisThrottlerStorage,
        {
          provide: ConfigService,
          useValue: {
            get: vi.fn((key: string) =>
              key === 'REDIS_URL'
                ? 'rediss://default:secret@redis.cloud.example:16379'
                : undefined,
            ),
          },
        },
      ],
    }).compile();

    expect(mockRedisCtor).toHaveBeenCalledWith(
      expect.objectContaining({
        host: 'redis.cloud.example',
        port: 16379,
        username: 'default',
        password: 'secret',
        tls: { servername: 'redis.cloud.example' },
      }),
    );
  });
});
