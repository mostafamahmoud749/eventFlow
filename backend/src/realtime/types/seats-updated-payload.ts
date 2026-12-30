import type { SeatStatus } from '../../generated/prisma/client.js';

export type SeatsUpdatedPayload = {
  eventId: string;
  seatIds: string[];
  status: SeatStatus;
  updatedAt: string;
};
