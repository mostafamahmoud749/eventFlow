import { type INestApplicationContext, Logger } from '@nestjs/common';
import { IoAdapter } from '@nestjs/platform-socket.io';
import { createAdapter } from '@socket.io/redis-adapter';
import { Redis } from 'ioredis';
import type { Server, ServerOptions } from 'socket.io';

const DEFAULT_REDIS_ADAPTER_KEY_PREFIX = 'eventflow:socket.io';
const DEFAULT_CONNECT_TIMEOUT_MS = 5_000;

export interface RedisIoAdapterOptions {
  corsOrigins: string[];
  redisHost: string;
  redisPort: number;
  keyPrefix?: string;
  connectTimeoutMs?: number;
}

export class RedisIoAdapter extends IoAdapter {
  protected override readonly logger = new Logger(RedisIoAdapter.name);
  private readonly corsOrigins: string[];
  private readonly redisHost: string;
  private readonly redisPort: number;
  private readonly keyPrefix: string;
  private readonly connectTimeoutMs: number;
  private pubClient: Redis | null = null;
  private subClient: Redis | null = null;
  private adapterConstructor: ReturnType<typeof createAdapter> | null = null;

  constructor(app: INestApplicationContext, options: RedisIoAdapterOptions) {
    super(app);
    this.corsOrigins = options.corsOrigins;
    this.redisHost = options.redisHost;
    this.redisPort = options.redisPort;
    this.keyPrefix = options.keyPrefix ?? DEFAULT_REDIS_ADAPTER_KEY_PREFIX;
    this.connectTimeoutMs =
      options.connectTimeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS;
  }

  get isRedisConnected(): boolean {
    return this.adapterConstructor !== null;
  }

  async connectToRedis(): Promise<void> {
    if (this.adapterConstructor) {
      return;
    }

    const pubClient = new Redis({
      host: this.redisHost,
      port: this.redisPort,
      lazyConnect: true,
      connectTimeout: this.connectTimeoutMs,
    });
    const subClient = pubClient.duplicate();

    pubClient.on('error', (error: Error) => {
      this.logger.warn(`Socket.IO Redis pub client error: ${error.message}`);
    });
    subClient.on('error', (error: Error) => {
      this.logger.warn(`Socket.IO Redis sub client error: ${error.message}`);
    });

    this.pubClient = pubClient;
    this.subClient = subClient;

    try {
      await Promise.all([pubClient.connect(), subClient.connect()]);
      this.adapterConstructor = createAdapter(pubClient, subClient, {
        key: this.keyPrefix,
      });
    } catch (error) {
      await this.dispose();
      throw error;
    }
  }

  override createIOServer(
    port: number | undefined,
    options?: Partial<ServerOptions>,
  ): Server {
    const serverOptions: Partial<ServerOptions> = {
      ...options,
      cors: options?.cors ?? {
        origin: this.corsOrigins,
        methods: ['GET', 'POST'],
      },
    };

    const server = super.createIOServer(port, serverOptions);

    if (this.adapterConstructor) {
      server.adapter(this.adapterConstructor);
    }

    return server;
  }

  async dispose(): Promise<void> {
    const pubClient = this.pubClient;
    const subClient = this.subClient;
    this.pubClient = null;
    this.subClient = null;
    this.adapterConstructor = null;

    await Promise.all([
      this.closeRedisClient(pubClient),
      this.closeRedisClient(subClient),
    ]);
  }

  private async closeRedisClient(client: Redis | null): Promise<void> {
    if (!client) {
      return;
    }

    if (client.status === 'ready') {
      await client.quit().catch(() => {
        client.disconnect();
      });
      return;
    }

    client.disconnect();
  }
}
