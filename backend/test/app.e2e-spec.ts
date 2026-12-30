import { type INestApplication } from '@nestjs/common';
import { Test, type TestingModule } from '@nestjs/testing';
import { Redis } from 'ioredis';
import request from 'supertest';
import { type App } from 'supertest/types.js';
import { AppModule } from './../src/app.module.js';
import { PrismaService } from './../src/prisma/prisma.service.js';

describe('Health Probe (e2e)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaService;

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication();
    await app.init();
    prisma = app.get(PrismaService);
  });

  afterAll(async () => {
    if (app) {
      await app.close();
    }
  });

  it('GET /health returns 200 when Postgres and Redis are healthy', async () => {
    const res = await request(app.getHttpServer()).get('/health').expect(200);

    expect(res.body).toEqual({
      status: 'ok',
      timestamp: expect.any(String) as string,
      checks: {
        postgres: 'up',
        redis: 'up',
      },
    });
  });

  it('GET /health returns 503 when Postgres check fails', async () => {
    const spy = vi
      .spyOn(prisma, '$queryRaw')
      .mockRejectedValueOnce(new Error('Postgres unavailable'));

    try {
      const res = await request(app.getHttpServer()).get('/health').expect(503);

      expect(res.body).toEqual({
        status: 'degraded',
        timestamp: expect.any(String) as string,
        checks: {
          postgres: 'down',
          redis: 'up',
        },
      });
    } finally {
      spy.mockRestore();
    }
  });

  it('GET /health returns 503 when Redis check fails', async () => {
    const spy = vi
      .spyOn(Redis.prototype, 'ping')
      .mockRejectedValueOnce(new Error('Redis unavailable'));

    try {
      const res = await request(app.getHttpServer()).get('/health').expect(503);

      expect(res.body).toEqual({
        status: 'degraded',
        timestamp: expect.any(String) as string,
        checks: {
          postgres: 'up',
          redis: 'down',
        },
      });
    } finally {
      spy.mockRestore();
    }
  });

  it('GET / no longer serves the boilerplate Hello World route', async () => {
    await request(app.getHttpServer()).get('/').expect(404);
  });
});
