import { Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import z from 'zod';

@Injectable()
export class SeatsService {
  constructor(private readonly prisma: PrismaService) {}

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
    const seatSummary = await this.seatSummary(eventDetails.id);
    const seats = eventDetails.seats.map((seat) => {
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
