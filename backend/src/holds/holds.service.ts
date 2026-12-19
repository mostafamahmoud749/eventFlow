import {
  BadRequestException,
  ConflictException,
  HttpStatus,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import {
  MAX_SEATS_PER_USER_PER_EVENT,
  type CreateHoldDto,
} from './dto/create-hold.dto.js';
import { IdempotencyService } from '../idempotency/idempotency.service.js';
import {
  type BookingStatus,
  Prisma,
  type SeatStatus,
} from '../generated/prisma/client.js';
import type { HoldQueryDto } from './dto/hold-query.dto.js';

const HOLD_INCLUDE = {
  bookingSeats: {
    select: {
      unitPrice: true,
      seat: {
        select: {
          id: true,
          row: true,
          number: true,
          status: true,
          ticketClassId: true,
          ticketClass: {
            select: { name: true },
          },
        },
      },
    },
    orderBy: [
      { seat: { row: 'asc' as const } },
      { seat: { number: 'asc' as const } },
    ],
  },
} satisfies Prisma.BookingInclude;

type HoldWithRelations = Prisma.BookingGetPayload<{
  include: typeof HOLD_INCLUDE;
}>;

@Injectable()
export class HoldsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly idempotencyService: IdempotencyService,
  ) {}

  private serializeHold(hold: HoldWithRelations) {
    return {
      id: hold.id,
      eventId: hold.eventId,
      status: hold.status,
      expiresAt: hold.expiresAt.toISOString(),
      subtotal: Number(hold.subtotal),
      serviceFee: Number(hold.serviceFee),
      totalPrice: Number(hold.totalPrice),
      currency: hold.currency,
      attendeeName: hold.attendeeName,
      attendeeEmail: hold.attendeeEmail,
      seats: hold.bookingSeats.map(({ unitPrice, seat }) => ({
        id: seat.id,
        row: seat.row,
        number: seat.number,
        label: `${seat.row}${seat.number}`,
        ticketClassId: seat.ticketClassId,
        tier: seat.ticketClass.name,
        price: Number(unitPrice),
        status: seat.status,
      })),
    };
  }

  async getHolds(userId: string, dto: HoldQueryDto) {
    const { eventId } = dto;

    const holds = await this.prisma.booking.findMany({
      where: {
        userId,
        status: 'PENDING',
        expiresAt: { gt: new Date() },
        ...(eventId && { eventId }),
      },
      include: HOLD_INCLUDE,
      orderBy: { expiresAt: 'asc' },
    });

    return holds.map((hold) => this.serializeHold(hold));
  }

  async getHold(userId: string, holdId: string) {
    const hold = await this.prisma.booking.findUnique({
      where: {
        userId,
        id: holdId,
      },
      include: HOLD_INCLUDE,
    });

    if (!hold) throw new NotFoundException('Hold not found');

    const serializedHold = this.serializeHold(hold);

    if (hold.status === 'PENDING' && hold.expiresAt <= new Date()) {
      return { ...serializedHold, status: 'EXPIRED' as const };
    }

    return serializedHold;
  }

  async createHold(userId: string, key: string, payload: CreateHoldDto) {
    const { eventId, seatIds } = payload;
    const sortedSeatIds = [...new Set(seatIds)].sort();

    const { data } = await this.idempotencyService.execute(
      {
        userId,
        key,
        endpoint: 'POST /holds',
        payload: { eventId, seatIds: sortedSeatIds },
        statusCode: HttpStatus.CREATED,
      },
      async (tx) => {
        const now = new Date();
        const user = await tx.user.findUnique({
          where: { id: userId },
          select: { name: true, email: true },
        });
        if (!user) throw new UnauthorizedException('User not found');

        await tx.$executeRaw`
          SELECT pg_advisory_xact_lock(
            hashtextextended(${`hold:${userId}:${eventId}`}, 0)
          )
        `;

        const expiresAt = new Date(now.getTime() + 10 * 60 * 1000);

        const lockedEvent = await tx.$queryRaw<{ id: string }[]>`
          SELECT id
          FROM "Event"
          WHERE id = ${eventId}
          FOR SHARE
        `;

        if (lockedEvent.length === 0) {
          throw new NotFoundException('Event not found');
        }

        const event = await tx.event.findUniqueOrThrow({
          where: { id: eventId },
          include: {
            ticketClasses: {
              select: { id: true, price: true },
            },
          },
        });

        if (event.status !== 'PUBLISHED') {
          throw new BadRequestException(
            'Cannot hold seats for an event that is not published',
          );
        }

        if (event.startsAt <= now) {
          throw new BadRequestException(
            'Cannot hold seats for an event that has already started',
          );
        }

        const alreadyHeld = await tx.seat.count({
          where: {
            eventId,
            status: 'HELD',
            currentBooking: {
              userId,
              status: 'PENDING',
              expiresAt: { gt: now },
            },
          },
        });

        if (alreadyHeld + sortedSeatIds.length > MAX_SEATS_PER_USER_PER_EVENT) {
          throw new ConflictException(
            `You can hold at most ${MAX_SEATS_PER_USER_PER_EVENT} seats for this event`,
          );
        }

        const seats = await tx.$queryRaw<
          {
            id: string;
            row: string;
            number: number;
            status: SeatStatus;
            eventId: string;
            ticketClassId: string;
            currentBookingId: string | null;
          }[]
        >`
          SELECT id, row, number, status, "eventId", "ticketClassId", "currentBookingId"
          FROM "Seat"
          WHERE id IN (${Prisma.join(sortedSeatIds)})
          ORDER BY id ASC
          FOR UPDATE
        `;

        const allBelongToEvent = seats.every(
          (seat) => seat.eventId === eventId,
        );
        if (seats.length !== sortedSeatIds.length || !allBelongToEvent) {
          throw new NotFoundException(
            'One or more requested seats do not belong to this event',
          );
        }

        const allAvailable = seats.every(
          (seat) =>
            seat.status === 'AVAILABLE' && seat.currentBookingId === null,
        );
        if (!allAvailable) {
          throw new ConflictException(
            'One or more selected seats are unavailable',
          );
        }

        const classById = new Map(event.ticketClasses.map((tc) => [tc.id, tc]));

        const subtotalCents = seats.reduce((sum, seat) => {
          const tc = classById.get(seat.ticketClassId);
          if (!tc) {
            throw new ConflictException(
              `Missing ticket class for seat ${seat.row}${seat.number}`,
            );
          }
          return sum + Math.round(Number(tc.price) * 100);
        }, 0);

        const serviceFeeCents = Math.round(subtotalCents * 0.05);
        const totalCents = subtotalCents + serviceFeeCents;

        const subtotal = (subtotalCents / 100).toFixed(2);
        const serviceFee = (serviceFeeCents / 100).toFixed(2);
        const totalPrice = (totalCents / 100).toFixed(2);

        const booking = await tx.booking.create({
          data: {
            userId,
            eventId,
            subtotal,
            serviceFee,
            totalPrice,
            expiresAt,
            idempotencyKey: key,
            attendeeName: user.name,
            attendeeEmail: user.email,
          },
        });

        await tx.bookingSeat.createMany({
          data: seats.map((seat) => ({
            bookingId: booking.id,
            seatId: seat.id,
            unitPrice: classById.get(seat.ticketClassId)!.price,
          })),
        });

        const updatedSeats = await tx.seat.updateMany({
          where: {
            id: { in: sortedSeatIds },
            status: 'AVAILABLE',
            currentBookingId: null,
          },
          data: {
            status: 'HELD',
            currentBookingId: booking.id,
          },
        });

        if (updatedSeats.count !== sortedSeatIds.length) {
          throw new ConflictException(
            'One or more selected seats are no longer available',
          );
        }

        await tx.bookingEvent.create({
          data: {
            bookingId: booking.id,
            action: 'CREATED',
            metadata: {
              seatIds: sortedSeatIds,
              expiresAt: expiresAt.toISOString(),
            },
          },
        });

        const saved = await tx.booking.findUniqueOrThrow({
          where: { id: booking.id },
          include: HOLD_INCLUDE,
        });

        return this.serializeHold(saved);
      },
    );

    return data;
  }

  async deleteHold(userId: string, holdId: string): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const [hold] = await tx.$queryRaw<
        { id: string; status: BookingStatus; expiresAt: Date }[]
      >`
        SELECT id, status, "expiresAt"
        FROM "Booking"
        WHERE id = ${holdId} AND "userId" = ${userId}
        FOR UPDATE
      `;

      if (!hold) throw new NotFoundException('Hold not found');

      if (hold.status === 'CANCELLED' || hold.status === 'EXPIRED') return;

      if (hold.status === 'CONFIRMED') {
        throw new ConflictException('Cannot release a confirmed booking');
      }

      const now = new Date();
      const nextStatus = hold.expiresAt <= now ? 'EXPIRED' : 'CANCELLED';

      const heldSeats = await tx.$queryRaw<{ id: string }[]>`
        SELECT id
        FROM "Seat"
        WHERE "currentBookingId" = ${holdId} AND status = 'HELD'
        ORDER BY id ASC
        FOR UPDATE
      `;
      const seatIds = heldSeats.map((seat) => seat.id);

      await tx.booking.update({
        where: { id: holdId },
        data: { status: nextStatus },
      });

      if (seatIds.length > 0) {
        await tx.seat.updateMany({
          where: {
            id: { in: seatIds },
            currentBookingId: holdId,
            status: 'HELD',
          },
          data: {
            status: 'AVAILABLE',
            currentBookingId: null,
          },
        });
      }

      await tx.bookingEvent.create({
        data: {
          bookingId: holdId,
          action: nextStatus,
          metadata: {
            seatIds,
            releasedAt: now.toISOString(),
          },
        },
      });
    });
  }
}
