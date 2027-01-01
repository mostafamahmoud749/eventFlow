import { InjectQueue } from '@nestjs/bullmq';
import {
  BadGatewayException,
  ConflictException,
  HttpStatus,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import type { Queue } from 'bullmq';
import {
  Prisma,
  type BookingStatus,
  type SeatStatus,
} from '../generated/prisma/client.js';
import {
  HOLD_EXPIRY_QUEUE,
  type HoldQueueJobData,
  holdExpiryJobId,
} from '../holds/holds.constants.js';
import { IdempotencyService } from '../idempotency/idempotency.service.js';
import { PaymentService } from '../payment/payment.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { RealtimeService } from '../realtime/realtime.service.js';
import type { JwtPayload } from '../auth/types/jwt-payload.js';
import type { BookingQueryDto } from './dto/booking-query.dto.js';
import type { CreatePaymentIntentDto } from './dto/create-payment-intent.dto.js';
import type { OrganizerBookingQueryDto } from './dto/organizer-booking-query.dto.js';
import type { HoldRow, SavedPayment } from './types/hold-row.js';
import type { PaymentSucceededOutcome } from './types/payment-succeeded-outcome.js';
import { TicketsService } from '../tickets/tickets.service.js';

const BOOKING_INCLUDE = {
  event: {
    select: {
      id: true,
      title: true,
      slug: true,
      coverImageUrl: true,
      startsAt: true,
      endsAt: true,
      organizerId: true,
      category: { select: { id: true, name: true, slug: true } },
      venue: { select: { id: true, name: true, area: true, city: true } },
    },
  },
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
          ticketClass: { select: { name: true } },
        },
      },
      ticket: {
        select: {
          id: true,
          qrCode: true,
          status: true,
          checkedInAt: true,
        },
      },
    },
    orderBy: [
      { seat: { row: 'asc' as const } },
      { seat: { number: 'asc' as const } },
    ],
  },
  payments: {
    select: {
      id: true,
      status: true,
      provider: true,
      amount: true,
      currency: true,
      createdAt: true,
    },
    orderBy: { createdAt: 'desc' as const },
    take: 1,
  },
} satisfies Prisma.BookingInclude;

type BookingWithRelations = Prisma.BookingGetPayload<{
  include: typeof BOOKING_INCLUDE;
}>;

@Injectable()
export class BookingsService {
  private readonly logger = new Logger(BookingsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly idempotencyService: IdempotencyService,
    private readonly paymentService: PaymentService,
    private readonly realtimeService: RealtimeService,
    private readonly ticketsService: TicketsService,
    @InjectQueue(HOLD_EXPIRY_QUEUE)
    private readonly holdExpiryQueue: Queue<HoldQueueJobData>,
  ) {}

  private ensureActiveHold<
    T extends { status: BookingStatus; expiresAt: Date },
  >(hold: T | undefined): T {
    if (!hold) throw new NotFoundException('Booking hold not found');
    if (hold.status === 'CONFIRMED') {
      throw new ConflictException('This booking has already been confirmed');
    }
    if (hold.status === 'CANCELLED') {
      throw new ConflictException('This seat hold has been cancelled');
    }
    if (hold.status === 'EXPIRED' || hold.expiresAt <= new Date()) {
      throw new ConflictException('This seat hold has expired');
    }
    return hold;
  }

  private serializeBooking(booking: BookingWithRelations) {
    const latestPayment = booking.payments[0] ?? null;

    return {
      id: booking.id,
      eventId: booking.eventId,
      status: booking.status,
      subtotal: Number(booking.subtotal),
      serviceFee: Number(booking.serviceFee),
      totalPrice: Number(booking.totalPrice),
      currency: booking.currency,
      attendeeName: booking.attendeeName,
      attendeeEmail: booking.attendeeEmail,
      expiresAt: booking.expiresAt.toISOString(),
      createdAt: booking.createdAt.toISOString(),
      event: {
        id: booking.event.id,
        title: booking.event.title,
        slug: booking.event.slug,
        coverImageUrl: booking.event.coverImageUrl,
        startsAt: booking.event.startsAt.toISOString(),
        endsAt: booking.event.endsAt?.toISOString() ?? null,
        category: booking.event.category,
        venue: booking.event.venue,
      },
      seats: booking.bookingSeats.map(({ unitPrice, seat }) => ({
        id: seat.id,
        row: seat.row,
        number: seat.number,
        label: `${seat.row}${seat.number}`,
        ticketClassId: seat.ticketClassId,
        tier: seat.ticketClass.name,
        price: Number(unitPrice),
        status: seat.status,
      })),
      tickets: booking.bookingSeats.flatMap(({ unitPrice, seat, ticket }) =>
        ticket
          ? [
              {
                id: ticket.id,
                qrCode: ticket.qrCode,
                status: ticket.status,
                checkedInAt: ticket.checkedInAt?.toISOString() ?? null,
                seatId: seat.id,
                seatLabel: `${seat.row}${seat.number}`,
                tier: seat.ticketClass.name,
                price: Number(unitPrice),
              },
            ]
          : [],
      ),
      payment: latestPayment
        ? {
            id: latestPayment.id,
            status: latestPayment.status,
            provider: latestPayment.provider,
            amount: Number(latestPayment.amount),
            currency: latestPayment.currency,
            createdAt: latestPayment.createdAt.toISOString(),
          }
        : null,
    };
  }

  async getBookings(userId: string, dto: BookingQueryDto) {
    const { status = 'CONFIRMED', timeframe, page, limit } = dto;
    const now = new Date();

    const bookings = await this.prisma.booking.findMany({
      where: {
        userId,
        status,
        ...(timeframe && {
          event: {
            startsAt: timeframe === 'upcoming' ? { gte: now } : { lt: now },
          },
        }),
      },
      include: BOOKING_INCLUDE,
      orderBy: { createdAt: 'desc' },
      skip: (page - 1) * limit,
      take: limit,
    });

    return bookings.map((booking) => this.serializeBooking(booking));
  }

  async getManagedBookings(user: JwtPayload, dto: OrganizerBookingQueryDto) {
    const { eventId, status = 'CONFIRMED', search, page, limit } = dto;

    const bookings = await this.prisma.booking.findMany({
      where: {
        ...(eventId && { eventId }),
        status,
        ...(user.role !== 'ADMIN' && {
          event: { organizerId: user.sub },
        }),
        ...(search && {
          OR: [
            { attendeeName: { contains: search, mode: 'insensitive' } },
            { attendeeEmail: { contains: search, mode: 'insensitive' } },
            { id: { contains: search, mode: 'insensitive' } },
          ],
        }),
      },
      include: BOOKING_INCLUDE,
      orderBy: { createdAt: 'desc' },
      skip: (page - 1) * limit,
      take: limit,
    });

    return bookings.map((booking) => this.serializeBooking(booking));
  }

  async getBooking(user: JwtPayload, bookingId: string) {
    const booking = await this.prisma.booking.findUnique({
      where: { id: bookingId },
      include: BOOKING_INCLUDE,
    });

    const canView =
      booking &&
      (booking.userId === user.sub ||
        user.role === 'ADMIN' ||
        booking.event.organizerId === user.sub);

    if (!canView) {
      throw new NotFoundException('Booking not found');
    }

    return this.serializeBooking(booking);
  }

  async createPaymentIntent(
    userId: string,
    bookingId: string,
    key: string,
    dto: CreatePaymentIntentDto,
  ) {
    const { data } = await this.idempotencyService.executeExternal(
      {
        userId,
        key,
        endpoint: `POST /bookings/${bookingId}/payment-intent`,
        payload: {
          bookingId,
          attendeeName: dto.attendeeName,
          attendeeEmail: dto.attendeeEmail,
        },
        statusCode: HttpStatus.OK,
      },
      async () => {
        const { hold, attendeeEmail, pendingPayment } =
          await this.prisma.$transaction(async (tx) => {
            const [row] = await tx.$queryRaw<HoldRow[]>`
          SELECT
            id,
            status,
            "expiresAt",
            "totalPrice",
            currency,
            "attendeeName",
            "attendeeEmail",
            "eventId"
          FROM "Booking"
          WHERE id = ${bookingId} AND "userId" = ${userId}
          FOR UPDATE
        `;

            const hold = this.ensureActiveHold(row);

            const event = await tx.event.findUnique({
              where: { id: hold.eventId },
              select: { status: true },
            });
            if (!event || event.status !== 'PUBLISHED') {
              throw new ConflictException(
                'This event is no longer available for booking',
              );
            }

            if (dto.attendeeName || dto.attendeeEmail) {
              await tx.booking.update({
                where: { id: hold.id },
                data: {
                  ...(dto.attendeeName && { attendeeName: dto.attendeeName }),
                  ...(dto.attendeeEmail && {
                    attendeeEmail: dto.attendeeEmail,
                  }),
                },
              });
            }

            const paidPayment = await tx.payment.findFirst({
              where: { bookingId: hold.id, status: 'SUCCESS' },
              select: { id: true },
            });
            if (paidPayment) {
              throw new ConflictException('This booking has already been paid');
            }

            const pendingPayment = await tx.payment.findFirst({
              where: {
                bookingId: hold.id,
                status: 'PENDING',
                provider: 'stripe',
                transactionId: { not: null },
              },
              orderBy: { createdAt: 'desc' },
              select: {
                id: true,
                amount: true,
                currency: true,
                transactionId: true,
              },
            });

            return {
              hold,
              attendeeEmail: dto.attendeeEmail ?? hold.attendeeEmail,
              pendingPayment,
            };
          });

        if (pendingPayment?.transactionId) {
          const intent = await this.paymentService.getIntent(
            pendingPayment.transactionId,
          );

          if (intent.status === 'succeeded') {
            throw new ConflictException(
              'Payment has already succeeded and your booking is being confirmed',
            );
          }
          if (intent.status === 'processing') {
            throw new ConflictException('Payment is currently being processed');
          }
          if (intent.status === 'canceled') {
            await this.prisma.payment.updateMany({
              where: { id: pendingPayment.id, status: 'PENDING' },
              data: { status: 'FAILED' },
            });
          } else if (intent.clientSecret) {
            return {
              paymentId: pendingPayment.id,
              paymentIntentId: intent.id,
              clientSecret: intent.clientSecret,
              amount: Number(pendingPayment.amount),
              currency: pendingPayment.currency,
            };
          }
        }

        const amountCents = Math.round(Number(hold.totalPrice) * 100);
        if (amountCents <= 0) {
          throw new ConflictException(
            'Booking total must be greater than zero',
          );
        }

        const intent = await this.paymentService.createIntent({
          amountCents,
          currency: hold.currency,
          bookingId: hold.id,
          userId,
          eventId: hold.eventId,
          receiptEmail: attendeeEmail,
          key: `booking:${hold.id}:pi:${key}`,
        });

        const clientSecret = intent.clientSecret;
        if (!clientSecret) {
          await this.paymentService.cancelIntent(intent.id);
          throw new BadGatewayException(
            'Stripe did not return a client secret',
          );
        }

        let saved: SavedPayment;
        try {
          saved = await this.prisma.$transaction(async (tx) => {
            const [current] = await tx.$queryRaw<
              { id: string; status: BookingStatus; expiresAt: Date }[]
            >`
          SELECT id, status, "expiresAt"
          FROM "Booking"
          WHERE id = ${hold.id} AND "userId" = ${userId}
          FOR UPDATE
        `;
            this.ensureActiveHold(current);

            const paid = await tx.payment.findFirst({
              where: { bookingId: hold.id, status: 'SUCCESS' },
              select: { id: true },
            });
            if (paid) {
              throw new ConflictException('This booking has already been paid');
            }

            const existing = await tx.payment.findFirst({
              where: {
                bookingId: hold.id,
                status: 'PENDING',
                provider: 'stripe',
                transactionId: { not: null },
              },
              orderBy: { createdAt: 'desc' },
              select: { id: true, transactionId: true },
            });
            if (existing?.transactionId) {
              return existing.transactionId === intent.id
                ? { paymentId: existing.id }
                : {
                    paymentId: existing.id,
                    reuseIntentId: existing.transactionId,
                  };
            }

            const payment = await tx.payment.create({
              data: {
                bookingId: hold.id,
                amount: hold.totalPrice,
                currency: hold.currency,
                status: 'PENDING',
                provider: 'stripe',
                transactionId: intent.id,
              },
              select: { id: true },
            });

            return { paymentId: payment.id };
          });
        } catch (error) {
          await this.paymentService.cancelIntent(intent.id);
          throw error;
        }

        if (saved.reuseIntentId) {
          await this.paymentService.cancelIntent(intent.id);
          const winner = await this.paymentService.getIntent(
            saved.reuseIntentId,
          );
          if (!winner.clientSecret) {
            throw new ConflictException(
              'A payment is already active for this hold',
            );
          }

          return {
            paymentId: saved.paymentId,
            paymentIntentId: winner.id,
            clientSecret: winner.clientSecret,
            amount: Number(hold.totalPrice),
            currency: hold.currency,
          };
        }

        return {
          paymentId: saved.paymentId,
          paymentIntentId: intent.id,
          clientSecret,
          amount: Number(hold.totalPrice),
          currency: hold.currency,
        };
      },
    );

    return data;
  }

  async handlePaymentSucceeded(
    intentId: string,
    bookingIdFromMeta?: string,
  ): Promise<void> {
    const paymentLookup = await this.prisma.payment.findUnique({
      where: { transactionId: intentId },
      select: { id: true, bookingId: true },
    });

    const bookingId = paymentLookup?.bookingId ?? bookingIdFromMeta;
    if (!bookingId) {
      this.logger.warn(
        `Ignoring payment_intent.succeeded for unknown intent ${intentId}`,
      );
      return;
    }

    const outcome = await this.prisma.$transaction<PaymentSucceededOutcome>(
      async (tx) => {
        const [booking] = await tx.$queryRaw<
          { id: string; eventId: string; status: BookingStatus }[]
        >`
          SELECT id, "eventId", status
          FROM "Booking"
          WHERE id = ${bookingId}
          FOR UPDATE
        `;

        if (!booking) return { action: 'ignored' };

        const payment = await tx.payment.findUnique({
          where: { transactionId: intentId },
          select: { id: true, status: true, amount: true, bookingId: true },
        });

        if (!payment || payment.bookingId !== booking.id) {
          return { action: 'ignored' };
        }
        if (payment.status === 'SUCCESS' || payment.status === 'REFUNDED') {
          return { action: 'ignored' };
        }

        if (booking.status === 'CONFIRMED') {
          return {
            action: 'refund',
            bookingId: booking.id,
            paymentId: payment.id,
            amount: payment.amount.toString(),
            reason: 'Booking was already confirmed by another payment',
          };
        }

        if (booking.status !== 'PENDING') {
          return {
            action: 'refund',
            bookingId: booking.id,
            paymentId: payment.id,
            amount: payment.amount.toString(),
            reason: `Hold was ${booking.status.toLowerCase()} before payment succeeded`,
          };
        }

        const bookingSeats = await tx.bookingSeat.findMany({
          where: { bookingId: booking.id },
          select: { id: true, seatId: true },
          orderBy: { seatId: 'asc' },
        });
        const seatIds = bookingSeats.map((bs) => bs.seatId);

        if (seatIds.length === 0) {
          return {
            action: 'refund',
            bookingId: booking.id,
            paymentId: payment.id,
            amount: payment.amount.toString(),
            reason: 'Booking has no seats to confirm',
          };
        }

        const lockedSeats = await tx.$queryRaw<
          { id: string; status: SeatStatus; currentBookingId: string | null }[]
        >`
          SELECT id, status, "currentBookingId"
          FROM "Seat"
          WHERE id IN (${Prisma.join(seatIds)})
          ORDER BY id ASC
          FOR UPDATE
        `;

        const allStillHeld =
          lockedSeats.length === seatIds.length &&
          lockedSeats.every(
            (seat) =>
              seat.status === 'HELD' && seat.currentBookingId === booking.id,
          );

        if (!allStillHeld) {
          return {
            action: 'refund',
            bookingId: booking.id,
            paymentId: payment.id,
            amount: payment.amount.toString(),
            reason: 'Held seats are no longer available',
          };
        }

        await tx.payment.update({
          where: { id: payment.id },
          data: { status: 'SUCCESS' },
        });

        await tx.booking.update({
          where: { id: booking.id },
          data: { status: 'CONFIRMED' },
        });

        await tx.seat.updateMany({
          where: {
            id: { in: seatIds },
            status: 'HELD',
            currentBookingId: booking.id,
          },
          data: { status: 'BOOKED' },
        });

        await tx.ticket.createMany({
          data: bookingSeats.map((bs) => ({
            bookingSeatId: bs.id,
            qrCode: this.ticketsService.generateQrCode(booking.eventId),
            status: 'VALID',
          })),
        });

        await tx.bookingEvent.create({
          data: {
            bookingId: booking.id,
            action: 'CONFIRMED',
            metadata: {
              paymentId: payment.id,
              transactionId: intentId,
              seatIds,
            },
          },
        });

        return {
          action: 'confirmed',
          bookingId: booking.id,
          eventId: booking.eventId,
          seatIds,
        };
      },
    );

    if (outcome.action === 'confirmed') {
      this.realtimeService.emitSeatsUpdated(
        outcome.eventId,
        outcome.seatIds,
        'BOOKED',
      );

      try {
        await this.holdExpiryQueue.remove(holdExpiryJobId(outcome.bookingId));
      } catch (error) {
        this.logger.warn(
          `Failed to remove expiry job for confirmed booking ${outcome.bookingId}: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
      return;
    }

    if (outcome.action === 'refund') {
      const refund = await this.paymentService.refundIntent(
        intentId,
        outcome.reason,
      );

      await this.prisma.$transaction(async (tx) => {
        const updated = await tx.payment.updateMany({
          where: {
            id: outcome.paymentId,
            status: { notIn: ['SUCCESS', 'REFUNDED'] },
          },
          data: { status: 'REFUNDED' },
        });

        if (updated.count === 0) return;

        await tx.refund.create({
          data: {
            paymentId: outcome.paymentId,
            amount: outcome.amount,
            reason: outcome.reason,
            status: 'COMPLETED',
            providerRefundId: refund.id,
          },
        });

        await tx.bookingEvent.create({
          data: {
            bookingId: outcome.bookingId,
            action: 'REFUNDED',
            metadata: {
              paymentId: outcome.paymentId,
              transactionId: intentId,
              providerRefundId: refund.id,
              reason: outcome.reason,
            },
          },
        });
      });
    }
  }

  async handlePaymentFailed(
    intentId: string,
    failureMessage?: string,
  ): Promise<void> {
    const payment = await this.prisma.payment.findUnique({
      where: { transactionId: intentId },
      select: { id: true, bookingId: true },
    });

    if (!payment) {
      this.logger.warn(
        `Ignoring payment_intent.payment_failed for unknown intent ${intentId}`,
      );
      return;
    }

    await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw<{ id: string }[]>`
        SELECT id
        FROM "Booking"
        WHERE id = ${payment.bookingId}
        FOR UPDATE
      `;

      const updated = await tx.payment.updateMany({
        where: { id: payment.id, status: 'PENDING' },
        data: { status: 'FAILED' },
      });

      if (updated.count === 0) return;

      await tx.bookingEvent.create({
        data: {
          bookingId: payment.bookingId,
          action: 'PAYMENT_FAILED',
          metadata: {
            paymentId: payment.id,
            transactionId: intentId,
            ...(failureMessage ? { reason: failureMessage } : {}),
          },
        },
      });
    });
  }
}
