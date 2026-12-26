export const HOLD_EXPIRY_QUEUE = 'hold-expiry';

export const HOLD_EXPIRY_JOB_NAME = 'expire-hold';

export interface HoldExpiryJobData {
  bookingId: string;
}

export function holdExpiryJobId(bookingId: string): string {
  return `hold-expiry-${bookingId}`;
}
