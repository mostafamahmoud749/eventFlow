import type { Env } from './../config/env.schema.js';
import { ConfigService } from '@nestjs/config';
import {
  BadRequestException,
  ConflictException,
  HttpStatus,
  Injectable,
  Logger,
  NotFoundException,
  type OnModuleInit,
  UnauthorizedException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import {
  MAX_SEATS_PER_USER_PER_EVENT,
  type CreateHoldDto,
} from './dto/create-hold.dto.js';
import { IdempotencyService } from '../idempotency/idempotency.service.js';
import { RealtimeService } from '../realtime/realtime.service.js';
import {
  type BookingStatus,
  Prisma,
  type SeatStatus,
} from '../generated/prisma/client.js';
import type { HoldQueryDto } from './dto/hold-query.dto.js';
import { Queue } from 'bullmq';
import { InjectQueue } from '@nestjs/bullmq';
import {
  HOLD_EXPIRY_JOB_NAME,
  HOLD_EXPIRY_QUEUE,
  HOLD_SWEEP_BATCH_SIZE,
  HOLD_SWEEP_JOB_NAME,
  HOLD_SWEEP_SCHEDULER_ID,
  type HoldQueueJobData,
  holdExpiryJobId,
} from './holds.constants.js';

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
export class HoldsService implements OnModuleInit {
  constructor(
    private readonly prisma: PrismaService,
    private readonly idempotencyService: IdempotencyService,
    private readonly config: ConfigService<Env, true>,
    private readonly realtimeService: RealtimeService,
    @InjectQueue(HOLD_EXPIRY_QUEUE)
    private readonly holdExpiryQueue: Queue<HoldQueueJobData>,
  ) {}

  async onModuleInit(): Promise<void> {
    if (this.config.get('NODE_ENV', { infer: true }) === 'test') {
      return;
    }

    const sweepIntervalMs =
      this.config.get('HOLD_SWEEP_INTERVAL_SECONDS', { infer: true }) * 1000;

    try {
      await this.holdExpiryQueue.upsertJobScheduler(
        HOLD_SWEEP_SCHEDULER_ID,
        { every: sweepIntervalMs },
        { name: HOLD_SWEEP_JOB_NAME, data: {} },
      );
    } catch (error) {
      Logger.error(
        'Failed to register hold expiry sweeper job scheduler',
        error instanceof Error ? error.stack : String(error),
        HoldsService.name,
      );
    }
  }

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

  async expireHold(bookingId: string): Promise<boolean> {
    const expired = await this.prisma.$transaction(async (tx) => {
      const [hold] = await tx.$queryRaw<
        {
          id: string;
          eventId: string;
          status: BookingStatus;
          expiresAt: Date;
        }[]
      >`
        SELECT id, "eventId", status, "expiresAt"
        FROM "Booking"
        WHERE id = ${bookingId}
        FOR UPDATE
      `;

      const now = new Date();
      if (!hold || hold.status !== 'PENDING' || hold.expiresAt > now) {
        return null;
      }

      const heldSeats = await tx.$queryRaw<{ id: string }[]>`
        SELECT id
        FROM "Seat"
        WHERE "currentBookingId" = ${bookingId} AND status = 'HELD'
        ORDER BY id ASC
        FOR UPDATE
      `;
      const seatIds = heldSeats.map((seat) => seat.id);

      await tx.booking.update({
        where: { id: bookingId },
        data: { status: 'EXPIRED' },
      });

      if (seatIds.length > 0) {
        await tx.seat.updateMany({
          where: {
            id: { in: seatIds },
            currentBookingId: bookingId,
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
          bookingId,
          action: 'EXPIRED',
          metadata: {
            seatIds,
            expiredAt: now.toISOString(),
          },
        },
      });

      return { eventId: hold.eventId, seatIds };
    });

    if (!expired) {
      return false;
    }

    if (expired.seatIds.length > 0) {
      this.realtimeService.emitSeatsUpdated(
        expired.eventId,
        expired.seatIds,
        'AVAILABLE',
      );
    }

    return true;
  }

  async sweepOverdueHolds(batchSize = HOLD_SWEEP_BATCH_SIZE): Promise<number> {
    const overdue = await this.prisma.booking.findMany({
      where: {
        status: 'PENDING',
        expiresAt: { lte: new Date() },
      },
      select: { id: true },
      orderBy: { expiresAt: 'asc' },
      take: batchSize,
    });

    let expiredCount = 0;
    for (const { id } of overdue) {
      try {
        const expired = await this.expireHold(id);
        if (expired) {
          expiredCount += 1;
        }
      } catch (error) {
        Logger.error(
          `Failed to expire overdue hold ${id} during sweep`,
          error instanceof Error ? error.stack : String(error),
          HoldsService.name,
        );
      }
    }

    return expiredCount;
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
    const ttlMs = this.config.get('HOLD_TTL_SECONDS', { infer: true }) * 1000;

    const { data, replayed } = await this.idempotencyService.execute(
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

        const expiresAt = new Date(now.getTime() + ttlMs);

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

    if (!replayed) {
      this.realtimeService.emitSeatsUpdated(eventId, sortedSeatIds, 'HELD');

      try {
        await this.holdExpiryQueue.add(
          HOLD_EXPIRY_JOB_NAME,
          { bookingId: data.id },
          {
            delay: ttlMs,
            jobId: holdExpiryJobId(data.id),
          },
        );
      } catch (error) {
        Logger.error(
          `Failed to enqueue expiry job for hold ${data.id}`,
          error instanceof Error ? error.stack : String(error),
          HoldsService.name,
        );
      }
    }
    return data;
  }

  async deleteHold(userId: string, holdId: string): Promise<void> {
    const released = await this.prisma.$transaction(async (tx) => {
      const [hold] = await tx.$queryRaw<
        {
          id: string;
          eventId: string;
          status: BookingStatus;
          expiresAt: Date;
        }[]
      >`
        SELECT id, "eventId", status, "expiresAt"
        FROM "Booking"
        WHERE id = ${holdId} AND "userId" = ${userId}
        FOR UPDATE
      `;

      if (!hold) throw new NotFoundException('Hold not found');

      if (hold.status === 'CANCELLED' || hold.status === 'EXPIRED') {
        return null;
      }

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

      return { eventId: hold.eventId, seatIds };
    });

    if (released) {
      if (released.seatIds.length > 0) {
        this.realtimeService.emitSeatsUpdated(
          released.eventId,
          released.seatIds,
          'AVAILABLE',
        );
      }

      try {
        await this.holdExpiryQueue.remove(holdExpiryJobId(holdId));
      } catch (error) {
        Logger.error(
          `Failed to remove expiry job for hold ${holdId}`,
          error instanceof Error ? error.stack : String(error),
          HoldsService.name,
        );
      }
    }
  }
}
