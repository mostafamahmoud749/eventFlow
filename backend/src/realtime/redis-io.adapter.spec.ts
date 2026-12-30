import type { INestApplicationContext } from '@nestjs/common';
import { IoAdapter } from '@nestjs/platform-socket.io';
import type { Server } from 'socket.io';
import { RedisIoAdapter } from './redis-io.adapter.js';

const {
  mockPubClient,
  mockSubClient,
  mockRedisCtor,
  mockAdapterFn,
  mockCreateAdapter,
} = vi.hoisted(() => {
  const sub = {
    status: 'wait' as string,
    connect: vi.fn<() => Promise<void>>(),
    quit: vi.fn<() => Promise<string>>(),
    disconnect: vi.fn<() => void>(),
    on: vi.fn(),
  };
  const pub = {
    status: 'wait' as string,
    connect: vi.fn<() => Promise<void>>(),
    quit: vi.fn<() => Promise<string>>(),
    disconnect: vi.fn<() => void>(),
    duplicate: vi.fn(() => sub),
    on: vi.fn(),
  };
  const adapterFn = vi.fn();
  return {
    mockPubClient: pub,
    mockSubClient: sub,
    mockRedisCtor: vi.fn(function () {
      return pub;
    }),
    mockAdapterFn: adapterFn,
    mockCreateAdapter: vi.fn(() => adapterFn),
  };
});

vi.mock('ioredis', () => ({
  Redis: mockRedisCtor,
}));

vi.mock('@socket.io/redis-adapter', () => ({
  createAdapter: mockCreateAdapter,
}));

describe('RedisIoAdapter', () => {
  const mockApp = {
    getHttpServer: vi.fn(() => ({})),
  } as unknown as INestApplicationContext;

  const mockSocketServer = {
    adapter: vi.fn(),
  };

  let adapter: RedisIoAdapter;

  beforeEach(() => {
    vi.clearAllMocks();
    mockPubClient.status = 'wait';
    mockSubClient.status = 'wait';
    mockPubClient.connect.mockImplementation(() => {
      mockPubClient.status = 'ready';
      return Promise.resolve();
    });
    mockSubClient.connect.mockImplementation(() => {
      mockSubClient.status = 'ready';
      return Promise.resolve();
    });
    mockPubClient.quit.mockResolvedValue('OK');
    mockSubClient.quit.mockResolvedValue('OK');

    adapter = new RedisIoAdapter(mockApp, {
      corsOrigins: ['http://localhost:3000', 'https://event-flow.example'],
      redis: {
        host: 'redis.local',
        port: 6380,
      },
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('connects pub/sub Redis clients once and creates the Socket.IO Redis adapter', async () => {
    await adapter.connectToRedis();
    await adapter.connectToRedis();

    expect(mockRedisCtor).toHaveBeenCalledTimes(1);
    expect(mockRedisCtor).toHaveBeenCalledWith({
      host: 'redis.local',
      port: 6380,
      lazyConnect: true,
      connectTimeout: 5_000,
    });
    expect(mockPubClient.duplicate).toHaveBeenCalledTimes(1);
    expect(mockPubClient.on).toHaveBeenCalledWith(
      'error',
      expect.any(Function),
    );
    expect(mockSubClient.on).toHaveBeenCalledWith(
      'error',
      expect.any(Function),
    );
    expect(mockPubClient.connect).toHaveBeenCalledTimes(1);
    expect(mockSubClient.connect).toHaveBeenCalledTimes(1);
    expect(mockCreateAdapter).toHaveBeenCalledWith(
      mockPubClient,
      mockSubClient,
      { key: 'eventflow:socket.io' },
    );
    expect(adapter.isRedisConnected).toBe(true);
  });

  it('cleans up both Redis clients and rethrows if connection fails', async () => {
    mockSubClient.connect.mockRejectedValueOnce(
      new Error('ECONNREFUSED 127.0.0.1:6380'),
    );

    await expect(adapter.connectToRedis()).rejects.toThrow('ECONNREFUSED');

    expect(adapter.isRedisConnected).toBe(false);
    expect(mockPubClient.quit).toHaveBeenCalledTimes(1);
    expect(mockSubClient.disconnect).toHaveBeenCalledTimes(1);
    expect(mockCreateAdapter).not.toHaveBeenCalled();
  });

  it('applies configured CORS origins and attaches the Redis adapter when connected', async () => {
    const superSpy = vi
      .spyOn(IoAdapter.prototype, 'createIOServer')
      .mockReturnValue(mockSocketServer as unknown as Server);

    await adapter.connectToRedis();
    const server = adapter.createIOServer(0, { path: '/socket.io' });

    expect(superSpy).toHaveBeenCalledWith(0, {
      path: '/socket.io',
      cors: {
        origin: ['http://localhost:3000', 'https://event-flow.example'],
        methods: ['GET', 'POST'],
      },
    });
    expect(mockSocketServer.adapter).toHaveBeenCalledWith(mockAdapterFn);
    expect(server).toBe(mockSocketServer);
  });

  it('falls back to in-memory Socket.IO adapter with CORS when Redis is not connected', () => {
    const superSpy = vi
      .spyOn(IoAdapter.prototype, 'createIOServer')
      .mockReturnValue(mockSocketServer as unknown as Server);

    adapter.createIOServer(0);

    expect(superSpy).toHaveBeenCalledWith(0, {
      cors: {
        origin: ['http://localhost:3000', 'https://event-flow.example'],
        methods: ['GET', 'POST'],
      },
    });
    expect(mockSocketServer.adapter).not.toHaveBeenCalled();
  });

  it('preserves explicit per-gateway CORS options when provided', () => {
    const superSpy = vi
      .spyOn(IoAdapter.prototype, 'createIOServer')
      .mockReturnValue(mockSocketServer as unknown as Server);

    adapter.createIOServer(0, {
      cors: { origin: 'https://custom.example', methods: ['GET'] },
    });

    expect(superSpy).toHaveBeenCalledWith(0, {
      cors: { origin: 'https://custom.example', methods: ['GET'] },
    });
  });

  it('disposes connected clients cleanly and is idempotent', async () => {
    await adapter.connectToRedis();

    await adapter.dispose();
    await adapter.dispose();

    expect(adapter.isRedisConnected).toBe(false);
    expect(mockPubClient.quit).toHaveBeenCalledTimes(1);
    expect(mockSubClient.quit).toHaveBeenCalledTimes(1);
  });

  it('forwards auth, db, and TLS options to the pub/sub Redis clients', async () => {
    const tlsAdapter = new RedisIoAdapter(mockApp, {
      corsOrigins: ['https://event-flow.example'],
      redis: {
        host: 'redis.cloud.example',
        port: 16379,
        username: 'default',
        password: 'secret',
        db: 1,
        tls: { servername: 'redis.cloud.example' },
      },
    });

    await tlsAdapter.connectToRedis();

    expect(mockRedisCtor).toHaveBeenCalledWith({
      host: 'redis.cloud.example',
      port: 16379,
      username: 'default',
      password: 'secret',
      db: 1,
      tls: { servername: 'redis.cloud.example' },
      lazyConnect: true,
      connectTimeout: 5_000,
    });
  });
});
