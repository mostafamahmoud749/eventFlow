import type { BookingStatus } from '../../generated/prisma/client.js';

export type HoldRow = {
  id: string;
  status: BookingStatus;
  expiresAt: Date;
  totalPrice: string;
  currency: string;
  attendeeName: string;
  attendeeEmail: string;
  eventId: string;
};

export type SavedPayment = {
  paymentId: string;
  reuseIntentId?: string;
};
