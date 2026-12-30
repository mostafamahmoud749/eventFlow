import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test, type TestingModule } from '@nestjs/testing';
import { Redis } from 'ioredis';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { AppModule } from '../src/app.module.js';

describe('Rate Limiting (e2e)', () => {
  let app: NestExpressApplication;
  let redis: Redis;

  async function clearThrottleKeys(): Promise<void> {
    const keys = await redis.keys('eventflow:throttle:*');
    if (keys.length > 0) {
      await redis.del(...keys);
    }
  }

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication<NestExpressApplication>();
    app.set('trust proxy', 1);
    await app.init();

    redis = new Redis({
      host: process.env.REDIS_HOST ?? 'localhost',
      port: Number(process.env.REDIS_PORT ?? 6379),
    });

    await clearThrottleKeys();
  });

  afterAll(async () => {
    if (redis) {
      await clearThrottleKeys();
      await redis.quit();
    }
    if (app) {
      await app.close();
    }
  });

  it('enforces strict rate limits on POST /auth/register via Redis and returns 429 with Retry-After', async () => {
    const server = app.getHttpServer() as App;
    const clientIp = '203.0.113.10';

    for (let attempt = 1; attempt <= 5; attempt++) {
      const res = await request(server)
        .post('/auth/register')
        .set('X-Forwarded-For', clientIp)
        .send({})
        .expect(400);

      expect(res.headers['x-ratelimit-limit']).toBe('5');
      expect(res.headers['x-ratelimit-remaining']).toBe(String(5 - attempt));
      expect(Number(res.headers['x-ratelimit-reset'])).toBeGreaterThan(0);
    }

    const blocked = await request(server)
      .post('/auth/register')
      .set('X-Forwarded-For', clientIp)
      .send({})
      .expect(429);

    expect(Number(blocked.headers['retry-after'])).toBeGreaterThan(0);

    // Different IP gets its own independent Redis bucket
    await request(server)
      .post('/auth/register')
      .set('X-Forwarded-For', '203.0.113.11')
      .send({})
      .expect(400);
  });

  it('exempts GET /health and POST /webhooks/stripe from throttling', async () => {
    const server = app.getHttpServer() as App;
    const clientIp = '203.0.113.20';

    for (let i = 0; i < 8; i++) {
      const healthRes = await request(server)
        .get('/health')
        .set('X-Forwarded-For', clientIp)
        .expect(200);
      expect(healthRes.headers['x-ratelimit-limit']).toBeUndefined();
    }

    for (let i = 0; i < 8; i++) {
      const webhookRes = await request(server)
        .post('/webhooks/stripe')
        .set('X-Forwarded-For', clientIp)
        .send({})
        .expect(400);
      expect(webhookRes.headers['x-ratelimit-limit']).toBeUndefined();
    }
  });
});
