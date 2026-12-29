import {
  BadGatewayException,
  ConflictException,
  HttpStatus,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { BookingStatus } from '../generated/prisma/client.js';
import { IdempotencyService } from '../idempotency/idempotency.service.js';
import { PaymentService } from '../payment/payment.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import type { CreatePaymentIntentDto } from './dto/create-payment-intent.dto.js';
import type { HoldRow, SavedPayment } from './types/hold-row.js';

@Injectable()
export class BookingsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly idempotencyService: IdempotencyService,
    private readonly paymentService: PaymentService,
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
}
