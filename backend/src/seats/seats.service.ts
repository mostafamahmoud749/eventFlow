import { Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import z from 'zod';
import { Prisma } from '../generated/prisma/client.js';
import type { GenerateGridParams } from './types/generate-grid-params.js';

@Injectable()
export class SeatsService {
  constructor(private readonly prisma: PrismaService) {}

  async generateGrid(
    tx: Prisma.TransactionClient,
    { eventId, rows, columns, vipClassId, standardClassId }: GenerateGridParams,
  ): Promise<void> {
    const seats: Prisma.SeatCreateManyInput[] = [];

    for (let rowIndex = 0; rowIndex < rows; rowIndex++) {
      const row = String.fromCharCode(65 + rowIndex);
      const ticketClassId = rowIndex < 2 ? vipClassId : standardClassId;

      for (let number = 1; number <= columns; number++) {
        seats.push({ eventId, row, number, ticketClassId });
      }
    }

    await tx.seat.createMany({ data: seats });
  }

  async regenerateGrid(
    tx: Prisma.TransactionClient,
    params: GenerateGridParams,
  ): Promise<void> {
    await tx.seat.deleteMany({ where: { eventId: params.eventId } });
    await this.generateGrid(tx, params);
  }

  async seatSummary(eventId: string) {
    const seatCounts = await this.prisma.seat.groupBy({
      by: ['status'],
      where: { eventId },
      _count: { _all: true },
    });

    const seatSummary = { total: 0, available: 0, held: 0, booked: 0 };
    for (const row of seatCounts) {
      seatSummary.total += row._count._all;
      if (row.status === 'AVAILABLE') seatSummary.available = row._count._all;
      if (row.status === 'HELD') seatSummary.held = row._count._all;
      if (row.status === 'BOOKED') seatSummary.booked = row._count._all;
    }
    return seatSummary;
  }

  async getSeats(eventIdOrSlug: string) {
    const isUuid = z.uuid().safeParse(eventIdOrSlug).success;
    const eventDetails = await this.prisma.event.findUnique({
      where: {
        ...(isUuid ? { id: eventIdOrSlug } : { slug: eventIdOrSlug }),
        status: 'PUBLISHED',
      },
      select: {
        id: true,
        rows: true,
        columns: true,
        status: true,
        ticketClasses: {
          select: { id: true, name: true, price: true },
          orderBy: { price: 'asc' },
        },
        seats: {
          select: {
            id: true,
            number: true,
            row: true,
            status: true,
            ticketClassId: true,
          },
          orderBy: [{ row: 'asc' }, { number: 'asc' }],
        },
      },
    });
    if (!eventDetails) {
      throw new NotFoundException('Event not found');
    }

    const ticketClasses = eventDetails.ticketClasses.map((tc) => ({
      id: tc.id,
      name: tc.name,
      price: Number(tc.price),
    }));

    const classById = new Map(ticketClasses.map((tc) => [tc.id, tc]));
    const seatSummary = {
      total: eventDetails.seats.length,
      available: 0,
      held: 0,
      booked: 0,
    };
    const seats = eventDetails.seats.map((seat) => {
      if (seat.status === 'AVAILABLE') seatSummary.available++;
      else if (seat.status === 'HELD') seatSummary.held++;
      else if (seat.status === 'BOOKED') seatSummary.booked++;

      const tc = classById.get(seat.ticketClassId);
      return {
        id: seat.id,
        row: seat.row,
        number: seat.number,
        label: `${seat.row}${seat.number}`,
        ticketClassId: seat.ticketClassId,
        tier: tc?.name ?? 'Standard',
        price: tc?.price ?? 0,
        status: seat.status,
      };
    });

    return {
      eventId: eventDetails.id,
      rows: eventDetails.rows,
      columns: eventDetails.columns,
      seatSummary,
      ticketClasses,
      seats,
    };
  }
}
