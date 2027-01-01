import { getQueueToken } from '@nestjs/bullmq';
import { ConflictException, NotFoundException } from '@nestjs/common';
import { Test, type TestingModule } from '@nestjs/testing';
import {
  HOLD_EXPIRY_QUEUE,
  holdExpiryJobId,
} from '../holds/holds.constants.js';
import { IdempotencyService } from '../idempotency/idempotency.service.js';
import { PaymentService } from '../payment/payment.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { RealtimeService } from '../realtime/realtime.service.js';
import { TicketsService } from '../tickets/tickets.service.js';
import { BookingsService } from './bookings.service.js';

function createMocks() {
  const tx = {
    $queryRaw: vi.fn(),
    event: { findUnique: vi.fn() },
    booking: { update: vi.fn() },
    bookingSeat: { findMany: vi.fn() },
    seat: { updateMany: vi.fn() },
    ticket: { createMany: vi.fn() },
    payment: {
      findFirst: vi.fn(),
      findUnique: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
    },
    refund: { create: vi.fn() },
    bookingEvent: { create: vi.fn() },
  };

  const prisma = {
    $transaction: vi.fn(
      async <T>(cb: (client: typeof tx) => Promise<T>): Promise<T> => cb(tx),
    ),
    booking: {
      findMany: vi.fn(),
      findUnique: vi.fn(),
    },
    payment: {
      findUnique: vi.fn(),
      updateMany: vi.fn(),
    },
  };

  const idempotencyService = {
    executeExternal: vi.fn(
      async <T>(_params: unknown, handler: () => Promise<T>) => ({
        data: await handler(),
        statusCode: 200,
        replayed: false,
      }),
    ),
  };

  const paymentService = {
    createIntent: vi.fn(),
    getIntent: vi.fn(),
    cancelIntent: vi.fn().mockResolvedValue(undefined),
    refundIntent: vi.fn(),
  };

  const realtimeService = {
    emitSeatsUpdated: vi.fn(),
  };

  let qrCounter = 0;
  const ticketsService = {
    generateQrCode: vi.fn((_eventId: string) => {
      qrCounter += 1;
      const suffix = String(qrCounter).padStart(2, '0');
      return `ef1.mockcode1234567890${suffix}.mocksig123456789012${suffix}`;
    }),
  };

  const holdExpiryQueue = {
    remove: vi.fn().mockResolvedValue(1),
  };

  return {
    tx,
    prisma,
    idempotencyService,
    paymentService,
    realtimeService,
    ticketsService,
    holdExpiryQueue,
  };
}

describe('BookingsService', () => {
  let service: BookingsService;
  let mocks: ReturnType<typeof createMocks>;

  const futureDate = new Date(Date.now() + 5 * 60_000);
  const baseHoldRow = {
    id: 'booking-1',
    status: 'PENDING' as const,
    expiresAt: futureDate,
    totalPrice: '472.50',
    currency: 'EGP',
    attendeeName: 'Mostafa',
    attendeeEmail: 'mostafa@example.com',
    eventId: 'event-1',
  };

  beforeEach(async () => {
    mocks = createMocks();

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        BookingsService,
        { provide: PrismaService, useValue: mocks.prisma },
        { provide: IdempotencyService, useValue: mocks.idempotencyService },
        { provide: PaymentService, useValue: mocks.paymentService },
        { provide: RealtimeService, useValue: mocks.realtimeService },
        { provide: TicketsService, useValue: mocks.ticketsService },
        {
          provide: getQueueToken(HOLD_EXPIRY_QUEUE),
          useValue: mocks.holdExpiryQueue,
        },
      ],
    }).compile();

    service = module.get(BookingsService);
  });

  describe('createPaymentIntent', () => {
    it('validates hold, creates a Stripe intent in piasters, and saves PENDING Payment', async () => {
      mocks.tx.$queryRaw
        .mockResolvedValueOnce([baseHoldRow])
        .mockResolvedValueOnce([
          { id: 'booking-1', status: 'PENDING', expiresAt: futureDate },
        ]);
      mocks.tx.event.findUnique.mockResolvedValue({ status: 'PUBLISHED' });
      mocks.tx.payment.findFirst
        .mockResolvedValueOnce(null) // TX 1 paidPayment
        .mockResolvedValueOnce(null) // TX 1 pendingPayment
        .mockResolvedValueOnce(null) // TX 2 paid
        .mockResolvedValueOnce(null); // TX 2 existing pending
      mocks.tx.payment.create.mockResolvedValue({ id: 'pay-1' });
      mocks.paymentService.createIntent.mockResolvedValue({
        id: 'pi_1',
        clientSecret: 'pi_1_secret_xyz',
        status: 'requires_payment_method',
      });

      const result = await service.createPaymentIntent(
        'user-1',
        'booking-1',
        'key-1',
        { attendeeName: 'Updated Name', attendeeEmail: 'new@example.com' },
      );

      expect(mocks.tx.booking.update).toHaveBeenCalledWith({
        where: { id: 'booking-1' },
        data: {
          attendeeName: 'Updated Name',
          attendeeEmail: 'new@example.com',
        },
      });
      expect(mocks.paymentService.createIntent).toHaveBeenCalledWith({
        amountCents: 47250,
        currency: 'EGP',
        bookingId: 'booking-1',
        userId: 'user-1',
        eventId: 'event-1',
        receiptEmail: 'new@example.com',
        key: 'booking:booking-1:pi:key-1',
      });
      expect(mocks.tx.payment.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            bookingId: 'booking-1',
            status: 'PENDING',
            provider: 'stripe',
            transactionId: 'pi_1',
          }),
        }),
      );
      expect(result).toEqual({
        paymentId: 'pay-1',
        paymentIntentId: 'pi_1',
        clientSecret: 'pi_1_secret_xyz',
        amount: 472.5,
        currency: 'EGP',
      });
    });

    it('reuses an existing PENDING Stripe PaymentIntent without creating a second bill', async () => {
      mocks.tx.$queryRaw.mockResolvedValueOnce([baseHoldRow]);
      mocks.tx.event.findUnique.mockResolvedValue({ status: 'PUBLISHED' });
      mocks.tx.payment.findFirst
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce({
          id: 'pay-existing',
          amount: '472.50',
          currency: 'EGP',
          transactionId: 'pi_existing',
        });
      mocks.paymentService.getIntent.mockResolvedValue({
        id: 'pi_existing',
        clientSecret: 'pi_existing_secret',
        status: 'requires_payment_method',
      });

      const result = await service.createPaymentIntent(
        'user-1',
        'booking-1',
        'key-refresh',
        {},
      );

      expect(mocks.paymentService.createIntent).not.toHaveBeenCalled();
      expect(result).toEqual({
        paymentId: 'pay-existing',
        paymentIntentId: 'pi_existing',
        clientSecret: 'pi_existing_secret',
        amount: 472.5,
        currency: 'EGP',
      });
    });

    it('cancels the newly created Stripe intent if the hold expired mid-call', async () => {
      const expiredDate = new Date(Date.now() - 1_000);
      mocks.tx.$queryRaw
        .mockResolvedValueOnce([baseHoldRow])
        .mockResolvedValueOnce([
          { id: 'booking-1', status: 'PENDING', expiresAt: expiredDate },
        ]);
      mocks.tx.event.findUnique.mockResolvedValue({ status: 'PUBLISHED' });
      mocks.tx.payment.findFirst
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce(null);
      mocks.paymentService.createIntent.mockResolvedValue({
        id: 'pi_orphan',
        clientSecret: 'pi_orphan_secret',
        status: 'requires_payment_method',
      });

      await expect(
        service.createPaymentIntent('user-1', 'booking-1', 'key-exp', {}),
      ).rejects.toThrow(ConflictException);

      expect(mocks.paymentService.cancelIntent).toHaveBeenCalledWith(
        'pi_orphan',
      );
    });

    it('cancels duplicate Stripe intent and returns winner on concurrent 2-tab race', async () => {
      mocks.tx.$queryRaw
        .mockResolvedValueOnce([baseHoldRow])
        .mockResolvedValueOnce([
          { id: 'booking-1', status: 'PENDING', expiresAt: futureDate },
        ]);
      mocks.tx.event.findUnique.mockResolvedValue({ status: 'PUBLISHED' });
      mocks.tx.payment.findFirst
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce({
          id: 'pay-winner',
          transactionId: 'pi_winner',
        });
      mocks.paymentService.createIntent.mockResolvedValue({
        id: 'pi_loser',
        clientSecret: 'pi_loser_secret',
        status: 'requires_payment_method',
      });
      mocks.paymentService.getIntent.mockResolvedValue({
        id: 'pi_winner',
        clientSecret: 'pi_winner_secret',
        status: 'requires_payment_method',
      });

      const result = await service.createPaymentIntent(
        'user-1',
        'booking-1',
        'key-tab2',
        {},
      );

      expect(mocks.paymentService.cancelIntent).toHaveBeenCalledWith(
        'pi_loser',
      );
      expect(result).toEqual({
        paymentId: 'pay-winner',
        paymentIntentId: 'pi_winner',
        clientSecret: 'pi_winner_secret',
        amount: 472.5,
        currency: 'EGP',
      });
    });

    it('rejects missing holds with 404 and expired holds with 409', async () => {
      mocks.tx.$queryRaw.mockResolvedValueOnce([]);
      await expect(
        service.createPaymentIntent('user-1', 'missing', 'k-1', {}),
      ).rejects.toThrow(NotFoundException);

      mocks.tx.$queryRaw.mockResolvedValueOnce([
        { ...baseHoldRow, status: 'EXPIRED' },
      ]);
      await expect(
        service.createPaymentIntent('user-1', 'booking-1', 'k-2', {}),
      ).rejects.toThrow(ConflictException);
    });
  });

  describe('handlePaymentSucceeded', () => {
    it('atomically confirms booking, marks seats BOOKED, issues tickets, and removes expiry job', async () => {
      mocks.prisma.payment.findUnique.mockResolvedValue({
        id: 'pay-1',
        bookingId: 'booking-1',
      });
      mocks.tx.$queryRaw
        .mockResolvedValueOnce([
          { id: 'booking-1', eventId: 'event-1', status: 'PENDING' },
        ])
        .mockResolvedValueOnce([
          { id: 'seat-1', status: 'HELD', currentBookingId: 'booking-1' },
          { id: 'seat-2', status: 'HELD', currentBookingId: 'booking-1' },
        ]);
      mocks.tx.payment.findUnique.mockResolvedValue({
        id: 'pay-1',
        status: 'PENDING',
        amount: '472.50',
        bookingId: 'booking-1',
      });
      mocks.tx.bookingSeat.findMany.mockResolvedValue([
        { id: 'bs-1', seatId: 'seat-1' },
        { id: 'bs-2', seatId: 'seat-2' },
      ]);

      await service.handlePaymentSucceeded('pi_1');

      expect(mocks.tx.payment.update).toHaveBeenCalledWith({
        where: { id: 'pay-1' },
        data: { status: 'SUCCESS' },
      });
      expect(mocks.tx.booking.update).toHaveBeenCalledWith({
        where: { id: 'booking-1' },
        data: { status: 'CONFIRMED' },
      });
      expect(mocks.tx.seat.updateMany).toHaveBeenCalledWith({
        where: {
          id: { in: ['seat-1', 'seat-2'] },
          status: 'HELD',
          currentBookingId: 'booking-1',
        },
        data: { status: 'BOOKED' },
      });
      expect(mocks.ticketsService.generateQrCode).toHaveBeenCalledTimes(2);
      expect(mocks.ticketsService.generateQrCode).toHaveBeenNthCalledWith(
        1,
        'event-1',
      );
      expect(mocks.ticketsService.generateQrCode).toHaveBeenNthCalledWith(
        2,
        'event-1',
      );
      expect(mocks.tx.ticket.createMany).toHaveBeenCalledWith({
        data: [
          {
            bookingSeatId: 'bs-1',
            qrCode: 'ef1.mockcode123456789001.mocksig12345678901201',
            status: 'VALID',
          },
          {
            bookingSeatId: 'bs-2',
            qrCode: 'ef1.mockcode123456789002.mocksig12345678901202',
            status: 'VALID',
          },
        ],
      });
      expect(mocks.tx.bookingEvent.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            bookingId: 'booking-1',
            action: 'CONFIRMED',
          }),
        }),
      );
      expect(mocks.realtimeService.emitSeatsUpdated).toHaveBeenCalledWith(
        'event-1',
        ['seat-1', 'seat-2'],
        'BOOKED',
      );
      expect(mocks.holdExpiryQueue.remove).toHaveBeenCalledWith(
        holdExpiryJobId('booking-1'),
      );
    });

    it('is a safe no-op when duplicate webhook arrives for an already SUCCESS payment', async () => {
      mocks.prisma.payment.findUnique.mockResolvedValue({
        id: 'pay-1',
        bookingId: 'booking-1',
      });
      mocks.tx.$queryRaw.mockResolvedValueOnce([
        { id: 'booking-1', eventId: 'event-1', status: 'CONFIRMED' },
      ]);
      mocks.tx.payment.findUnique.mockResolvedValue({
        id: 'pay-1',
        status: 'SUCCESS',
        amount: '472.50',
        bookingId: 'booking-1',
      });

      await service.handlePaymentSucceeded('pi_1');

      expect(mocks.tx.ticket.createMany).not.toHaveBeenCalled();
      expect(mocks.paymentService.refundIntent).not.toHaveBeenCalled();
      expect(mocks.realtimeService.emitSeatsUpdated).not.toHaveBeenCalled();
    });

    it('automatically refunds via Stripe if the hold already expired before payment settled', async () => {
      mocks.prisma.payment.findUnique.mockResolvedValue({
        id: 'pay-late',
        bookingId: 'booking-1',
      });
      mocks.tx.$queryRaw.mockResolvedValueOnce([
        { id: 'booking-1', eventId: 'event-1', status: 'EXPIRED' },
      ]);
      mocks.tx.payment.findUnique.mockResolvedValue({
        id: 'pay-late',
        status: 'PENDING',
        amount: '472.50',
        bookingId: 'booking-1',
      });
      mocks.paymentService.refundIntent.mockResolvedValue({
        id: 're_123',
        status: 'succeeded',
      });
      mocks.tx.payment.updateMany.mockResolvedValue({ count: 1 });

      await service.handlePaymentSucceeded('pi_late');

      expect(mocks.paymentService.refundIntent).toHaveBeenCalledWith(
        'pi_late',
        'Hold was expired before payment succeeded',
      );
      expect(mocks.tx.refund.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            paymentId: 'pay-late',
            status: 'COMPLETED',
            providerRefundId: 're_123',
          }),
        }),
      );
      expect(mocks.tx.bookingEvent.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            bookingId: 'booking-1',
            action: 'REFUNDED',
          }),
        }),
      );
      expect(mocks.tx.ticket.createMany).not.toHaveBeenCalled();
      expect(mocks.realtimeService.emitSeatsUpdated).not.toHaveBeenCalled();
    });
  });

  describe('handlePaymentFailed', () => {
    it('marks PENDING payment FAILED and logs PAYMENT_FAILED without releasing the hold', async () => {
      mocks.prisma.payment.findUnique.mockResolvedValue({
        id: 'pay-fail',
        bookingId: 'booking-1',
      });
      mocks.tx.$queryRaw.mockResolvedValueOnce([{ id: 'booking-1' }]);
      mocks.tx.payment.updateMany.mockResolvedValue({ count: 1 });

      await service.handlePaymentFailed('pi_fail', 'Your card was declined.');

      expect(mocks.tx.payment.updateMany).toHaveBeenCalledWith({
        where: { id: 'pay-fail', status: 'PENDING' },
        data: { status: 'FAILED' },
      });
      expect(mocks.tx.bookingEvent.create).toHaveBeenCalledWith({
        data: {
          bookingId: 'booking-1',
          action: 'PAYMENT_FAILED',
          metadata: {
            paymentId: 'pay-fail',
            transactionId: 'pi_fail',
            reason: 'Your card was declined.',
          },
        },
      });
      expect(mocks.tx.booking.update).not.toHaveBeenCalled();
      expect(mocks.tx.seat.updateMany).not.toHaveBeenCalled();
    });

    it('does nothing on duplicate payment_failed webhooks', async () => {
      mocks.prisma.payment.findUnique.mockResolvedValue({
        id: 'pay-fail',
        bookingId: 'booking-1',
      });
      mocks.tx.$queryRaw.mockResolvedValueOnce([{ id: 'booking-1' }]);
      mocks.tx.payment.updateMany.mockResolvedValue({ count: 0 });

      await service.handlePaymentFailed('pi_fail');

      expect(mocks.tx.bookingEvent.create).not.toHaveBeenCalled();
    });
  });

  describe('getBooking', () => {
    it('throws 404 when an unrelated attendee requests another user booking', async () => {
      mocks.prisma.booking.findUnique.mockResolvedValue({
        id: 'booking-1',
        userId: 'owner-user',
        event: { organizerId: 'organizer-1' },
      });

      await expect(
        service.getBooking(
          { sub: 'other-user', email: 'other@example.com', role: 'ATTENDEE' },
          'booking-1',
        ),
      ).rejects.toThrow(NotFoundException);
    });
  });
});
