export const HOLD_EXPIRY_QUEUE = 'hold-expiry';

export const HOLD_EXPIRY_JOB_NAME = 'expire-hold';

export const HOLD_SWEEP_JOB_NAME = 'sweep-overdue-holds';

export const HOLD_SWEEP_SCHEDULER_ID = 'hold-expiry-sweeper';

export const HOLD_SWEEP_INTERVAL_MS = 60_000;

export const HOLD_SWEEP_BATCH_SIZE = 100;

export interface HoldExpiryJobData {
  bookingId: string;
}

export type HoldSweepJobData = Record<string, never>;

export type HoldQueueJobData = HoldExpiryJobData | HoldSweepJobData;

export function holdExpiryJobId(bookingId: string): string {
  return `hold-expiry-${bookingId}`;
}
