import {
  BadRequestException,
  ConflictException,
  HttpStatus,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { JwtPayload } from '../auth/types/jwt-payload.js';
import type { Env } from '../config/env.schema.js';
import type { TicketStatus } from '../generated/prisma/client.js';
import { IdempotencyService } from '../idempotency/idempotency.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import type { CheckInTicketDto } from './dto/check-in-ticket.dto.js';

const QR_VERSION = 'ef1';
const BASE64URL_128BIT_REGEX = /^[A-Za-z0-9_-]{22}$/;
const DEFAULT_CHECK_IN_LEAD_MS = 60 * 60 * 1000;
const DEFAULT_CHECK_IN_DURATION_MS = 6 * 60 * 60 * 1000;

@Injectable()
export class TicketsService {
  constructor(
    private readonly config: ConfigService<Env, true>,
    private readonly idempotency: IdempotencyService,
    private readonly prisma: PrismaService,
  ) {}

  private signCode(eventId: string, code: string): string {
    const secret = this.config.get('TICKET_SIGNING_SECRET', { infer: true });

    return createHmac('sha256', secret)
      .update(`${eventId}:${code}`)
      .digest()
      .subarray(0, 16)
      .toString('base64url');
  }

  generateQrCode(eventId: string): string {
    const code = randomBytes(16).toString('base64url');

    return `${QR_VERSION}.${code}.${this.signCode(eventId, code)}`;
  }

  verifyQrCode(eventId: string, qrCode: string): boolean {
    const parts = qrCode.split('.');
    if (parts.length !== 3) {
      return false;
    }

    const [version, code, sig] = parts;
    if (
      version !== QR_VERSION ||
      !BASE64URL_128BIT_REGEX.test(code) ||
      !BASE64URL_128BIT_REGEX.test(sig)
    ) {
      return false;
    }

    const expected = this.signCode(eventId, code);
    const actualBuf = Buffer.from(sig, 'utf8');
    const expectedBuf = Buffer.from(expected, 'utf8');

    if (actualBuf.length !== expectedBuf.length) {
      return false;
    }

    return timingSafeEqual(actualBuf, expectedBuf);
  }

  async checkIn(
    dto: CheckInTicketDto,
    eventId: string,
    user: JwtPayload,
    key: string,
  ) {
    const { qrCode } = dto;

    if (!this.verifyQrCode(eventId, qrCode)) {
      throw new BadRequestException('Invalid ticket QR code');
    }

    const { data } = await this.idempotency.execute(
      {
        userId: user.sub,
        key,
        endpoint: 'POST /events/:eventId/check-in',
        payload: { eventId, qrCode },
        statusCode: HttpStatus.OK,
      },
      async (tx) => {
        const event = await tx.event.findUnique({
          where: {
            id: eventId,
            ...(user.role !== 'ADMIN' && { organizerId: user.sub }),
          },
          select: {
            id: true,
            status: true,
            doorsAt: true,
            startsAt: true,
            endsAt: true,
          },
        });

        if (!event) {
          throw new NotFoundException('Event not found');
        }
        if (event.status !== 'PUBLISHED') {
          throw new ConflictException('Event is not published');
        }

        const now = new Date();
        const opensAt =
          event.doorsAt ??
          new Date(event.startsAt.getTime() - DEFAULT_CHECK_IN_LEAD_MS);
        const closesAt =
          event.endsAt ??
          new Date(event.startsAt.getTime() + DEFAULT_CHECK_IN_DURATION_MS);

        if (now < opensAt) {
          throw new ConflictException('Check-in has not opened yet');
        }
        if (now > closesAt) {
          throw new ConflictException('Check-in window has closed');
        }

        const [locked] = await tx.$queryRaw<
          { id: string; status: TicketStatus; checkedInAt: Date | null }[]
        >`
          SELECT id, status, "checkedInAt"
          FROM "Ticket"
          WHERE "qrCode" = ${qrCode}
          FOR UPDATE
        `;

        if (!locked) {
          throw new NotFoundException('Ticket not found');
        }

        const ticket = await tx.ticket.findUniqueOrThrow({
          where: { id: locked.id },
          select: {
            id: true,
            status: true,
            checkedInAt: true,
            bookingSeat: {
              select: {
                seat: {
                  select: {
                    id: true,
                    row: true,
                    number: true,
                    ticketClass: { select: { name: true } },
                  },
                },
                booking: {
                  select: {
                    id: true,
                    eventId: true,
                    status: true,
                    attendeeName: true,
                    attendeeEmail: true,
                  },
                },
              },
            },
          },
        });

        const { seat, booking } = ticket.bookingSeat;
        const seatLabel = `${seat.row}${seat.number}`;

        if (booking.eventId !== eventId) {
          throw new BadRequestException('Ticket does not belong to this event');
        }
        if (booking.status !== 'CONFIRMED') {
          throw new ConflictException('Booking is not confirmed');
        }
        if (ticket.status === 'CANCELLED') {
          throw new ConflictException('Ticket has been cancelled');
        }
        if (ticket.status === 'USED') {
          throw new ConflictException({
            message: 'Ticket has already been used',
            checkedInAt: ticket.checkedInAt?.toISOString() ?? null,
            seatLabel,
            attendeeName: booking.attendeeName,
          });
        }

        await tx.ticket.update({
          where: { id: ticket.id },
          data: {
            status: 'USED',
            checkedInAt: now,
            checkedInById: user.sub,
          },
        });

        await tx.bookingEvent.create({
          data: {
            bookingId: booking.id,
            action: 'CHECKED_IN',
            metadata: {
              ticketId: ticket.id,
              seatId: seat.id,
              seatLabel,
              checkedInById: user.sub,
            },
          },
        });

        return {
          ticketId: ticket.id,
          status: 'USED' as const,
          checkedInAt: now.toISOString(),
          bookingId: booking.id,
          attendeeName: booking.attendeeName,
          attendeeEmail: booking.attendeeEmail,
          seatId: seat.id,
          seatLabel,
          tier: seat.ticketClass.name,
        };
      },
    );

    return data;
  }

  async getCheckInStats(eventId: string, user: JwtPayload) {
    const event = await this.prisma.event.findUnique({
      where: {
        id: eventId,
        ...(user.role !== 'ADMIN' && { organizerId: user.sub }),
      },
      select: { id: true },
    });

    if (!event) {
      throw new NotFoundException('Event not found');
    }

    const counts = await this.prisma.ticket.groupBy({
      by: ['status'],
      where: {
        bookingSeat: {
          booking: { eventId },
        },
      },
      _count: { _all: true },
    });

    let checkedIn = 0;
    let remaining = 0;
    let cancelled = 0;

    for (const row of counts) {
      if (row.status === 'USED') checkedIn = row._count._all;
      else if (row.status === 'VALID') remaining = row._count._all;
      else if (row.status === 'CANCELLED') cancelled = row._count._all;
    }

    return {
      eventId,
      totalIssued: checkedIn + remaining,
      checkedIn,
      remaining,
      cancelled,
    };
  }
}
