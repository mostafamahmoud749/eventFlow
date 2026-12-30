import { ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test, type TestingModule } from '@nestjs/testing';
import { AppService } from './app.service.js';
import { PrismaService } from './prisma/prisma.service.js';

const { mockRedisInstance, mockRedisCtor } = vi.hoisted(() => {
  const instance = {
    status: 'wait' as string,
    connect: vi.fn<() => Promise<void>>(),
    ping: vi.fn<() => Promise<string>>(),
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

describe('AppService', () => {
  let service: AppService;
  let prisma: { $queryRaw: ReturnType<typeof vi.fn> };

  beforeEach(async () => {
    vi.clearAllMocks();
    mockRedisInstance.status = 'wait';
    mockRedisInstance.connect.mockImplementation(() => {
      mockRedisInstance.status = 'ready';
      return Promise.resolve();
    });
    mockRedisInstance.ping.mockResolvedValue('PONG');
    mockRedisInstance.quit.mockResolvedValue('OK');

    prisma = {
      $queryRaw: vi.fn().mockResolvedValue([{ '?column?': 1 }]),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        AppService,
        { provide: PrismaService, useValue: prisma },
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

    service = module.get(AppService);
  });

  it('returns ok when Postgres SELECT 1 and Redis PING succeed', async () => {
    const result = await service.checkHealth();

    expect(result.status).toBe('ok');
    expect(result.checks).toEqual({ postgres: 'up', redis: 'up' });
    expect(Date.parse(result.timestamp)).not.toBeNaN();
    expect(prisma.$queryRaw).toHaveBeenCalledTimes(1);
    expect(mockRedisInstance.connect).toHaveBeenCalledTimes(1);
    expect(mockRedisInstance.ping).toHaveBeenCalledTimes(1);
  });

  it('reuses the connected Redis client on subsequent probes', async () => {
    await service.checkHealth();
    await service.checkHealth();

    expect(mockRedisInstance.connect).toHaveBeenCalledTimes(1);
    expect(mockRedisInstance.ping).toHaveBeenCalledTimes(2);
  });

  it('deduplicates concurrent cold-start Redis connect calls', async () => {
    let resolveConnect!: () => void;
    mockRedisInstance.connect.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          resolveConnect = () => {
            mockRedisInstance.status = 'ready';
            resolve();
          };
        }),
    );

    const first = service.checkHealth();
    const second = service.checkHealth();
    resolveConnect();

    await expect(Promise.all([first, second])).resolves.toHaveLength(2);
    expect(mockRedisInstance.connect).toHaveBeenCalledTimes(1);
    expect(mockRedisInstance.ping).toHaveBeenCalledTimes(2);
  });

  it('throws 503 with postgres=down when Postgres fails', async () => {
    prisma.$queryRaw.mockRejectedValueOnce(new Error('Connection refused'));

    try {
      await service.checkHealth();
      expect.unreachable('Expected ServiceUnavailableException');
    } catch (error) {
      expect(error).toBeInstanceOf(ServiceUnavailableException);
      expect(
        (error as ServiceUnavailableException).getResponse(),
      ).toMatchObject({
        status: 'degraded',
        checks: { postgres: 'down', redis: 'up' },
      });
    }
  });

  it('throws 503 with redis=down when Redis PING fails or returns unexpected reply', async () => {
    mockRedisInstance.ping.mockRejectedValueOnce(new Error('Redis timeout'));

    try {
      await service.checkHealth();
      expect.unreachable('Expected ServiceUnavailableException');
    } catch (error) {
      expect(error).toBeInstanceOf(ServiceUnavailableException);
      expect(
        (error as ServiceUnavailableException).getResponse(),
      ).toMatchObject({
        status: 'degraded',
        checks: { postgres: 'up', redis: 'down' },
      });
    }

    mockRedisInstance.ping.mockResolvedValueOnce('UNEXPECTED');

    try {
      await service.checkHealth();
      expect.unreachable('Expected ServiceUnavailableException');
    } catch (error) {
      expect(error).toBeInstanceOf(ServiceUnavailableException);
      expect(
        (error as ServiceUnavailableException).getResponse(),
      ).toMatchObject({
        status: 'degraded',
        checks: { postgres: 'up', redis: 'down' },
      });
    }
  });

  it('throws 503 with both dependencies down when both probes fail', async () => {
    prisma.$queryRaw.mockRejectedValueOnce(new Error('DB down'));
    mockRedisInstance.connect.mockRejectedValueOnce(new Error('Redis down'));

    try {
      await service.checkHealth();
      expect.unreachable('Expected ServiceUnavailableException');
    } catch (error) {
      expect(error).toBeInstanceOf(ServiceUnavailableException);
      expect(
        (error as ServiceUnavailableException).getResponse(),
      ).toMatchObject({
        status: 'degraded',
        checks: { postgres: 'down', redis: 'down' },
      });
    }
  });

  it('quits gracefully on module destroy when ready and disconnects otherwise', async () => {
    mockRedisInstance.status = 'wait';
    await service.onModuleDestroy();
    expect(mockRedisInstance.disconnect).toHaveBeenCalledTimes(1);
    expect(mockRedisInstance.quit).not.toHaveBeenCalled();

    mockRedisInstance.status = 'ready';
    await service.onModuleDestroy();
    expect(mockRedisInstance.quit).toHaveBeenCalledTimes(1);
  });

  it('passes parsed REDIS_URL auth and TLS options to ioredis when REDIS_URL is set', async () => {
    mockRedisCtor.mockClear();

    await Test.createTestingModule({
      providers: [
        AppService,
        { provide: PrismaService, useValue: prisma },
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
