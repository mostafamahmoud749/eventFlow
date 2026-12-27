import { Logger } from '@nestjs/common';
import { Test, type TestingModule } from '@nestjs/testing';
import type { Job } from 'bullmq';
import { HoldExpiryProcessor } from './hold-expiry.processor.js';
import {
  HOLD_EXPIRY_JOB_NAME,
  type HoldExpiryJobData,
} from './holds.constants.js';
import { HoldsService } from './holds.service.js';

describe('HoldExpiryProcessor', () => {
  let processor: HoldExpiryProcessor;
  let holdsService: { expireHold: ReturnType<typeof vi.fn> };

  beforeEach(async () => {
    holdsService = {
      expireHold: vi.fn(),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        HoldExpiryProcessor,
        { provide: HoldsService, useValue: holdsService },
      ],
    }).compile();

    processor = module.get(HoldExpiryProcessor);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('process', () => {
    it('delegates expire-hold jobs to holdsService.expireHold and logs when expired', async () => {
      holdsService.expireHold.mockResolvedValueOnce(true);
      const logSpy = vi
        .spyOn(Logger.prototype, 'log')
        .mockImplementation(() => undefined);

      const job = {
        id: 'hold-expiry-hold-1',
        name: HOLD_EXPIRY_JOB_NAME,
        data: { bookingId: 'hold-1' },
      } as Job<HoldExpiryJobData>;

      await processor.process(job);

      expect(holdsService.expireHold).toHaveBeenCalledWith('hold-1');
      expect(logSpy).toHaveBeenCalledWith('Expired hold hold-1');
    });

    it('does not log expiry when expireHold returns false (already resolved)', async () => {
      holdsService.expireHold.mockResolvedValueOnce(false);
      const logSpy = vi
        .spyOn(Logger.prototype, 'log')
        .mockImplementation(() => undefined);

      const job = {
        id: 'hold-expiry-hold-1',
        name: HOLD_EXPIRY_JOB_NAME,
        data: { bookingId: 'hold-1' },
      } as Job<HoldExpiryJobData>;

      await processor.process(job);

      expect(holdsService.expireHold).toHaveBeenCalledWith('hold-1');
      expect(logSpy).not.toHaveBeenCalled();
    });

    it('rethrows errors from expireHold so BullMQ retries the job', async () => {
      holdsService.expireHold.mockRejectedValueOnce(new Error('DB timeout'));

      const job = {
        id: 'hold-expiry-hold-1',
        name: HOLD_EXPIRY_JOB_NAME,
        data: { bookingId: 'hold-1' },
      } as Job<HoldExpiryJobData>;

      await expect(processor.process(job)).rejects.toThrow('DB timeout');
    });

    it('warns and ignores unknown job names', async () => {
      const warnSpy = vi
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => undefined);

      const job = {
        id: 'job-99',
        name: 'unexpected-job',
        data: { bookingId: 'hold-1' },
      } as Job<HoldExpiryJobData>;

      await processor.process(job);

      expect(holdsService.expireHold).not.toHaveBeenCalled();
      expect(warnSpy).toHaveBeenCalledWith(
        'Ignoring unknown job "unexpected-job" (id=job-99)',
      );
    });
  });

  describe('onFailed', () => {
    it('logs job details and error stack when a job fails', () => {
      const errorSpy = vi
        .spyOn(Logger.prototype, 'error')
        .mockImplementation(() => undefined);
      const err = new Error('transient error');
      const job = {
        id: 'hold-expiry-hold-1',
        name: HOLD_EXPIRY_JOB_NAME,
        data: { bookingId: 'hold-1' },
      } as Job<HoldExpiryJobData>;

      processor.onFailed(job, err);

      expect(errorSpy).toHaveBeenCalledWith(
        `Job ${HOLD_EXPIRY_JOB_NAME} (id=hold-expiry-hold-1) failed: transient error`,
        err.stack,
      );
    });

    it('handles undefined job safely when logging stalled failure', () => {
      const errorSpy = vi
        .spyOn(Logger.prototype, 'error')
        .mockImplementation(() => undefined);
      const err = new Error('stalled job removed');

      processor.onFailed(undefined, err);

      expect(errorSpy).toHaveBeenCalledWith(
        'Job unknown (id=unknown) failed: stalled job removed',
        err.stack,
      );
    });
  });
});
