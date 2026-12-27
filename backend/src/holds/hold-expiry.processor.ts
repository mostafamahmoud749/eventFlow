import { OnWorkerEvent, Processor, WorkerHost } from '@nestjs/bullmq';
import {
  HOLD_EXPIRY_JOB_NAME,
  HOLD_EXPIRY_QUEUE,
  HOLD_SWEEP_JOB_NAME,
  type HoldQueueJobData,
} from './holds.constants.js';
import { Logger } from '@nestjs/common';
import { HoldsService } from './holds.service.js';
import type { Job } from 'bullmq';

@Processor(HOLD_EXPIRY_QUEUE, { concurrency: 5 })
export class HoldExpiryProcessor extends WorkerHost {
  private readonly logger = new Logger(HoldExpiryProcessor.name);

  constructor(private readonly holdsService: HoldsService) {
    super();
  }

  async process(job: Job<HoldQueueJobData>): Promise<void> {
    switch (job.name) {
      case HOLD_EXPIRY_JOB_NAME: {
        if (!('bookingId' in job.data)) {
          this.logger.warn(
            `Skipping malformed ${HOLD_EXPIRY_JOB_NAME} job (id=${job.id})`,
          );
          return;
        }
        const expired = await this.holdsService.expireHold(job.data.bookingId);
        if (expired) {
          this.logger.log(`Expired hold ${job.data.bookingId}`);
        }
        return;
      }
      case HOLD_SWEEP_JOB_NAME: {
        const expiredCount = await this.holdsService.sweepOverdueHolds();
        if (expiredCount > 0) {
          this.logger.log(`Swept ${expiredCount} overdue hold(s)`);
        }
        return;
      }
      default:
        this.logger.warn(`Ignoring unknown job "${job.name}" (id=${job.id})`);
    }
  }

  @OnWorkerEvent('failed')
  onFailed(job: Job<HoldQueueJobData> | undefined, error: Error): void {
    this.logger.error(
      `Job ${job?.name ?? 'unknown'} (id=${job?.id ?? 'unknown'}) failed: ${error.message}`,
      error.stack,
    );
  }
}
