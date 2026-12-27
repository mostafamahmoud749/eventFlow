import { Logger } from '@nestjs/common';
import { Test, type TestingModule } from '@nestjs/testing';
import type { Job } from 'bullmq';
import { HoldExpiryProcessor } from './hold-expiry.processor.js';
import {
  HOLD_EXPIRY_JOB_NAME,
  HOLD_SWEEP_JOB_NAME,
  type HoldQueueJobData,
} from './holds.constants.js';
import { HoldsService } from './holds.service.js';

describe('HoldExpiryProcessor', () => {
  let processor: HoldExpiryProcessor;
  let holdsService: {
    expireHold: ReturnType<typeof vi.fn>;
    sweepOverdueHolds: ReturnType<typeof vi.fn>;
  };

  beforeEach(async () => {
    holdsService = {
      expireHold: vi.fn(),
      sweepOverdueHolds: vi.fn(),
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
      } as Job<HoldQueueJobData>;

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
      } as Job<HoldQueueJobData>;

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
      } as Job<HoldQueueJobData>;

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
      } as Job<HoldQueueJobData>;

      await processor.process(job);

      expect(holdsService.expireHold).not.toHaveBeenCalled();
      expect(holdsService.sweepOverdueHolds).not.toHaveBeenCalled();
      expect(warnSpy).toHaveBeenCalledWith(
        'Ignoring unknown job "unexpected-job" (id=job-99)',
      );
    });

    it('warns and skips malformed expire-hold jobs missing bookingId', async () => {
      const warnSpy = vi
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => undefined);

      const job = {
        id: 'bad-job-1',
        name: HOLD_EXPIRY_JOB_NAME,
        data: {},
      } as Job<HoldQueueJobData>;

      await processor.process(job);

      expect(holdsService.expireHold).not.toHaveBeenCalled();
      expect(warnSpy).toHaveBeenCalledWith(
        `Skipping malformed ${HOLD_EXPIRY_JOB_NAME} job (id=bad-job-1)`,
      );
    });

    it('delegates sweep-overdue-holds jobs to sweepOverdueHolds and logs when holds are expired', async () => {
      holdsService.sweepOverdueHolds.mockResolvedValueOnce(3);
      const logSpy = vi
        .spyOn(Logger.prototype, 'log')
        .mockImplementation(() => undefined);

      const job = {
        id: 'repeat-1',
        name: HOLD_SWEEP_JOB_NAME,
        data: {},
      } as Job<HoldQueueJobData>;

      await processor.process(job);

      expect(holdsService.sweepOverdueHolds).toHaveBeenCalledTimes(1);
      expect(logSpy).toHaveBeenCalledWith('Swept 3 overdue hold(s)');
    });

    it('stays quiet when sweepOverdueHolds expires 0 holds', async () => {
      holdsService.sweepOverdueHolds.mockResolvedValueOnce(0);
      const logSpy = vi
        .spyOn(Logger.prototype, 'log')
        .mockImplementation(() => undefined);

      const job = {
        id: 'repeat-2',
        name: HOLD_SWEEP_JOB_NAME,
        data: {},
      } as Job<HoldQueueJobData>;

      await processor.process(job);

      expect(holdsService.sweepOverdueHolds).toHaveBeenCalledTimes(1);
      expect(logSpy).not.toHaveBeenCalled();
    });

    it('rethrows errors from sweepOverdueHolds so BullMQ retries the job', async () => {
      holdsService.sweepOverdueHolds.mockRejectedValueOnce(
        new Error('DB unreachable'),
      );

      const job = {
        id: 'repeat-3',
        name: HOLD_SWEEP_JOB_NAME,
        data: {},
      } as Job<HoldQueueJobData>;

      await expect(processor.process(job)).rejects.toThrow('DB unreachable');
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
      } as Job<HoldQueueJobData>;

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
