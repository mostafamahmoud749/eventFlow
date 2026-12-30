import { Injectable, Logger } from '@nestjs/common';
import type { Namespace } from 'socket.io';
import type { SeatStatus } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import type { SeatsUpdatedPayload } from './types/seats-updated-payload.js';

@Injectable()
export class RealtimeService {
  private readonly logger = new Logger(RealtimeService.name);
  private server: Namespace | null = null;

  constructor(private readonly prisma: PrismaService) {}

  setServer(server: Namespace): void {
    this.server = server;
  }

  async canJoinEvent(eventId: string): Promise<boolean> {
    const event = await this.prisma.event.findUnique({
      where: { id: eventId },
      select: { status: true },
    });

    return event?.status === 'PUBLISHED';
  }

  emitSeatsUpdated(
    eventId: string,
    seatIds: string[],
    status: SeatStatus,
  ): void {
    if (!this.server || seatIds.length === 0) {
      return;
    }

    const payload: SeatsUpdatedPayload = {
      eventId,
      seatIds,
      status,
      updatedAt: new Date().toISOString(),
    };

    try {
      this.server.to(`event:${eventId}`).emit('seats:updated', payload);
    } catch (error) {
      this.logger.warn(
        `Failed to broadcast seats:updated for event ${eventId}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }
}
