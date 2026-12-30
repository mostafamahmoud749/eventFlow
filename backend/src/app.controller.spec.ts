import { ServiceUnavailableException } from '@nestjs/common';
import { Test, type TestingModule } from '@nestjs/testing';
import { AppController } from './app.controller.js';
import { AppService, type HealthCheckResponse } from './app.service.js';

describe('AppController', () => {
  let appController: AppController;
  let appService: {
    checkHealth: ReturnType<typeof vi.fn>;
  };

  beforeEach(async () => {
    appService = {
      checkHealth: vi.fn(),
    };

    const app: TestingModule = await Test.createTestingModule({
      controllers: [AppController],
      providers: [{ provide: AppService, useValue: appService }],
    }).compile();

    appController = app.get<AppController>(AppController);
  });

  describe('GET /health', () => {
    it('returns healthy status when Postgres and Redis are up', async () => {
      const payload: HealthCheckResponse = {
        status: 'ok',
        timestamp: '2026-12-30T00:00:00.000Z',
        checks: { postgres: 'up', redis: 'up' },
      };
      appService.checkHealth.mockResolvedValueOnce(payload);

      await expect(appController.getHealth()).resolves.toEqual(payload);
      expect(appService.checkHealth).toHaveBeenCalledTimes(1);
    });

    it('propagates 503 ServiceUnavailableException when degraded', async () => {
      const degraded = new ServiceUnavailableException({
        status: 'degraded',
        timestamp: '2026-12-30T00:00:00.000Z',
        checks: { postgres: 'up', redis: 'down' },
      });
      appService.checkHealth.mockRejectedValueOnce(degraded);

      await expect(appController.getHealth()).rejects.toBe(degraded);
    });
  });
});
