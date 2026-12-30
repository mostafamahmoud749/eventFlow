import {
  BadRequestException,
  ConflictException,
  HttpStatus,
  Logger,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { getQueueToken } from '@nestjs/bullmq';
import { ConfigService } from '@nestjs/config';
import { Test, type TestingModule } from '@nestjs/testing';
import type { Prisma } from '../generated/prisma/client.js';
import { IdempotencyService } from '../idempotency/idempotency.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { RealtimeService } from '../realtime/realtime.service.js';
import { MAX_SEATS_PER_USER_PER_EVENT } from './dto/create-hold.dto.js';
import {
  HOLD_EXPIRY_JOB_NAME,
  HOLD_EXPIRY_QUEUE,
  HOLD_SWEEP_BATCH_SIZE,
  HOLD_SWEEP_JOB_NAME,
  HOLD_SWEEP_SCHEDULER_ID,
  holdExpiryJobId,
} from './holds.constants.js';
import { HoldsService } from './holds.service.js';
import { createTransactionMock } from '../../test/utils/prisma-mock.js';

function createPrismaMock() {
  const tx = {
    $executeRaw: vi.fn().mockResolvedValue(1),
    $queryRaw: vi.fn(),
    user: { findUnique: vi.fn() },
    event: { findUniqueOrThrow: vi.fn() },
    seat: {
      count: vi.fn(),
      updateMany: vi.fn(),
    },
    booking: {
      create: vi.fn(),
      findUniqueOrThrow: vi.fn(),
      update: vi.fn(),
    },
    bookingSeat: { createMany: vi.fn() },
    bookingEvent: { create: vi.fn() },
  };

  const prisma = {
    booking: {
      findMany: vi.fn(),
      findUnique: vi.fn(),
    },
    $transaction: createTransactionMock(tx),
  };

  return { prisma, tx };
}

function makeHoldRecord(overrides: Record<string, unknown> = {}) {
  return {
    id: 'hold-1',
    eventId: 'event-1',
    status: 'PENDING',
    expiresAt: new Date(Date.now() + 10 * 60 * 1000),
    subtotal: '300.50',
    serviceFee: '15.03',
    totalPrice: '315.53',
    currency: 'EGP',
    attendeeName: 'Mostafa',
    attendeeEmail: 'mostafa@example.com',
    bookingSeats: [
      {
        unitPrice: '100.50',
        seat: {
          id: 'seat-a',
          row: 'A',
          number: 1,
          status: 'HELD',
          ticketClassId: 'std-tc',
          ticketClass: { name: 'Standard' },
        },
      },
      {
        unitPrice: '200.00',
        seat: {
          id: 'seat-b',
          row: 'A',
          number: 2,
          status: 'HELD',
          ticketClassId: 'vip-tc',
          ticketClass: { name: 'VIP' },
        },
      },
    ],
    ...overrides,
  };
}

describe('HoldsService', () => {
  let service: HoldsService;
  let prisma: ReturnType<typeof createPrismaMock>['prisma'];
  let tx: ReturnType<typeof createPrismaMock>['tx'];
  let idempotencyService: { execute: ReturnType<typeof vi.fn> };
  let configService: { get: ReturnType<typeof vi.fn> };
  let realtimeService: { emitSeatsUpdated: ReturnType<typeof vi.fn> };
  let holdExpiryQueue: {
    add: ReturnType<typeof vi.fn>;
    remove: ReturnType<typeof vi.fn>;
    upsertJobScheduler: ReturnType<typeof vi.fn>;
  };

  const futureEvent = {
    id: 'event-1',
    status: 'PUBLISHED',
    startsAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
    ticketClasses: [
      { id: 'std-tc', price: '100.50' },
      { id: 'vip-tc', price: '200.00' },
    ],
  };

  const availableSeats = [
    {
      id: 'seat-a',
      row: 'A',
      number: 1,
      status: 'AVAILABLE',
      eventId: 'event-1',
      ticketClassId: 'std-tc',
      currentBookingId: null,
    },
    {
      id: 'seat-b',
      row: 'A',
      number: 2,
      status: 'AVAILABLE',
      eventId: 'event-1',
      ticketClassId: 'vip-tc',
      currentBookingId: null,
    },
  ];

  beforeEach(async () => {
    const mocks = createPrismaMock();
    prisma = mocks.prisma;
    tx = mocks.tx;

    idempotencyService = {
      execute: vi.fn(
        async <T>(
          params: { statusCode: number },
          handler: (txClient: Prisma.TransactionClient) => Promise<T>,
        ) => ({
          data: await handler(tx as unknown as Prisma.TransactionClient),
          statusCode: params.statusCode,
          replayed: false,
        }),
      ),
    };

    configService = {
      get: vi.fn((key: string) => {
        if (key === 'HOLD_TTL_SECONDS') return 600;
        if (key === 'HOLD_SWEEP_INTERVAL_SECONDS') return 60;
        if (key === 'NODE_ENV') return 'development';
        throw new Error(`Unexpected config key: ${key}`);
      }),
    };

    realtimeService = {
      emitSeatsUpdated: vi.fn(),
    };

    holdExpiryQueue = {
      add: vi.fn().mockResolvedValue({}),
      remove: vi.fn().mockResolvedValue(1),
      upsertJobScheduler: vi.fn().mockResolvedValue({}),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        HoldsService,
        { provide: PrismaService, useValue: prisma },
        { provide: IdempotencyService, useValue: idempotencyService },
        { provide: ConfigService, useValue: configService },
        { provide: RealtimeService, useValue: realtimeService },
        {
          provide: getQueueToken(HOLD_EXPIRY_QUEUE),
          useValue: holdExpiryQueue,
        },
      ],
    }).compile();

    service = module.get(HoldsService);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('getHolds', () => {
    it('returns active serialized PENDING holds and forwards optional eventId filter', async () => {
      prisma.booking.findMany.mockResolvedValue([makeHoldRecord()]);

      const holds = await service.getHolds('user-1', { eventId: 'event-1' });

      expect(prisma.booking.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            userId: 'user-1',
            status: 'PENDING',
            eventId: 'event-1',
          }),
        }),
      );
      expect(holds[0]).toMatchObject({
        id: 'hold-1',
        subtotal: 300.5,
        serviceFee: 15.03,
        totalPrice: 315.53,
      });
      expect(holds[0]?.seats[0]?.label).toBe('A1');
    });
  });

  describe('getHold', () => {
    it('returns the serialized hold with PENDING status when still active', async () => {
      prisma.booking.findUnique.mockResolvedValue(makeHoldRecord());

      const hold = await service.getHold('user-1', 'hold-1');

      expect(hold.status).toBe('PENDING');
      expect(hold.seats).toHaveLength(2);
    });

    it('returns EXPIRED status on read when a PENDING hold has passed expiresAt', async () => {
      prisma.booking.findUnique.mockResolvedValue(
        makeHoldRecord({
          status: 'PENDING',
          expiresAt: new Date(Date.now() - 1_000),
        }),
      );

      const hold = await service.getHold('user-1', 'hold-1');

      expect(hold.status).toBe('EXPIRED');
    });

    it('throws NotFoundException when hold is not found', async () => {
      prisma.booking.findUnique.mockResolvedValue(null);

      await expect(service.getHold('user-1', 'missing-hold')).rejects.toThrow(
        NotFoundException,
      );
    });
  });

  describe('createHold', () => {
    function setupValidCreateFlow() {
      tx.user.findUnique.mockResolvedValue({
        name: 'Mostafa',
        email: 'mostafa@example.com',
      });
      tx.$queryRaw
        .mockResolvedValueOnce([{ id: 'event-1' }])
        .mockResolvedValueOnce(availableSeats);
      tx.event.findUniqueOrThrow.mockResolvedValue(futureEvent);
      tx.seat.count.mockResolvedValue(0);
      tx.booking.create.mockResolvedValue({ id: 'hold-1' });
      tx.bookingSeat.createMany.mockResolvedValue({ count: 2 });
      tx.seat.updateMany.mockResolvedValue({ count: 2 });
      tx.bookingEvent.create.mockResolvedValue({});
      tx.booking.findUniqueOrThrow.mockResolvedValue(makeHoldRecord());
    }

    it('sorts seatIds, computes 5% fee in integer cents, holds seats, and logs CREATED', async () => {
      setupValidCreateFlow();

      const result = await service.createHold('user-1', 'idem-1', {
        eventId: 'event-1',
        seatIds: ['seat-b', 'seat-a'],
      });

      expect(idempotencyService.execute).toHaveBeenCalledWith(
        {
          userId: 'user-1',
          key: 'idem-1',
          endpoint: 'POST /holds',
          payload: { eventId: 'event-1', seatIds: ['seat-a', 'seat-b'] },
          statusCode: HttpStatus.CREATED,
        },
        expect.any(Function),
      );
      expect(tx.$executeRaw).toHaveBeenCalledTimes(1);
      expect(tx.booking.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          subtotal: '300.50',
          serviceFee: '15.03',
          totalPrice: '315.53',
          idempotencyKey: 'idem-1',
        }),
      });
      expect(tx.bookingSeat.createMany).toHaveBeenCalledWith({
        data: [
          { bookingId: 'hold-1', seatId: 'seat-a', unitPrice: '100.50' },
          { bookingId: 'hold-1', seatId: 'seat-b', unitPrice: '200.00' },
        ],
      });
      expect(tx.seat.updateMany).toHaveBeenCalledWith({
        where: {
          id: { in: ['seat-a', 'seat-b'] },
          status: 'AVAILABLE',
          currentBookingId: null,
        },
        data: { status: 'HELD', currentBookingId: 'hold-1' },
      });
      expect(tx.bookingEvent.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          bookingId: 'hold-1',
          action: 'CREATED',
        }),
      });
      expect(holdExpiryQueue.add).toHaveBeenCalledWith(
        HOLD_EXPIRY_JOB_NAME,
        { bookingId: 'hold-1' },
        { delay: 600_000, jobId: holdExpiryJobId('hold-1') },
      );
      expect(realtimeService.emitSeatsUpdated).toHaveBeenCalledWith(
        'event-1',
        ['seat-a', 'seat-b'],
        'HELD',
      );
      expect(result.totalPrice).toBe(315.53);
    });

    it('uses HOLD_TTL_SECONDS for both expiresAt and delayed expiry job', async () => {
      const fixedNow = new Date('2026-12-27T12:00:00.000Z');
      vi.useFakeTimers();
      vi.setSystemTime(fixedNow);

      try {
        configService.get.mockReturnValueOnce(45);
        setupValidCreateFlow();

        await service.createHold('user-1', 'idem-ttl', {
          eventId: 'event-1',
          seatIds: ['seat-a', 'seat-b'],
        });

        expect(tx.booking.create).toHaveBeenCalledWith({
          data: expect.objectContaining({
            expiresAt: new Date(fixedNow.getTime() + 45_000),
          }),
        });
        expect(holdExpiryQueue.add).toHaveBeenCalledWith(
          HOLD_EXPIRY_JOB_NAME,
          { bookingId: 'hold-1' },
          { delay: 45_000, jobId: holdExpiryJobId('hold-1') },
        );
      } finally {
        vi.useRealTimers();
      }
    });

    it('does not enqueue an expiry job when response is an idempotent replay', async () => {
      const replayedHold = {
        id: 'hold-1',
        eventId: 'event-1',
        status: 'PENDING',
        expiresAt: new Date(Date.now() + 600_000).toISOString(),
        subtotal: 300.5,
        serviceFee: 15.03,
        totalPrice: 315.53,
        currency: 'EGP',
        attendeeName: 'Mostafa',
        attendeeEmail: 'mostafa@example.com',
        seats: [],
      };
      idempotencyService.execute.mockResolvedValueOnce({
        data: replayedHold,
        statusCode: HttpStatus.CREATED,
        replayed: true,
      });

      const result = await service.createHold('user-1', 'idem-replay', {
        eventId: 'event-1',
        seatIds: ['seat-a', 'seat-b'],
      });

      expect(result).toEqual(replayedHold);
      expect(holdExpiryQueue.add).not.toHaveBeenCalled();
      expect(realtimeService.emitSeatsUpdated).not.toHaveBeenCalled();
    });

    it('logs and still returns the created hold if enqueueing the expiry job fails', async () => {
      setupValidCreateFlow();
      const redisError = new Error('Redis unavailable');
      holdExpiryQueue.add.mockRejectedValueOnce(redisError);
      const loggerSpy = vi
        .spyOn(Logger, 'error')
        .mockImplementation(() => undefined);

      const result = await service.createHold('user-1', 'idem-redis-fail', {
        eventId: 'event-1',
        seatIds: ['seat-a', 'seat-b'],
      });

      expect(result.id).toBe('hold-1');
      expect(loggerSpy).toHaveBeenCalledWith(
        'Failed to enqueue expiry job for hold hold-1',
        redisError.stack,
        HoldsService.name,
      );
    });

    it('throws UnauthorizedException if authenticated user does not exist', async () => {
      tx.user.findUnique.mockResolvedValue(null);

      await expect(
        service.createHold('ghost-user', 'idem-1', {
          eventId: 'event-1',
          seatIds: ['seat-a'],
        }),
      ).rejects.toThrow(UnauthorizedException);
    });

    it('throws NotFoundException if event does not exist', async () => {
      tx.user.findUnique.mockResolvedValue({ name: 'M', email: 'm@e.com' });
      tx.$queryRaw.mockResolvedValueOnce([]);

      await expect(
        service.createHold('user-1', 'idem-1', {
          eventId: 'missing-event',
          seatIds: ['seat-a'],
        }),
      ).rejects.toThrow(NotFoundException);
    });

    it('throws BadRequestException if event is not published or already started', async () => {
      tx.user.findUnique.mockResolvedValue({ name: 'M', email: 'm@e.com' });
      tx.$queryRaw.mockResolvedValue([{ id: 'event-1' }]);

      tx.event.findUniqueOrThrow.mockResolvedValueOnce({
        ...futureEvent,
        status: 'DRAFT',
      });
      await expect(
        service.createHold('user-1', 'idem-1', {
          eventId: 'event-1',
          seatIds: ['seat-a'],
        }),
      ).rejects.toThrow(BadRequestException);

      tx.event.findUniqueOrThrow.mockResolvedValueOnce({
        ...futureEvent,
        startsAt: new Date(Date.now() - 60_000),
      });
      await expect(
        service.createHold('user-1', 'idem-1', {
          eventId: 'event-1',
          seatIds: ['seat-a'],
        }),
      ).rejects.toThrow(BadRequestException);
    });

    it('throws ConflictException when per-user seat quota would be exceeded', async () => {
      tx.user.findUnique.mockResolvedValue({ name: 'M', email: 'm@e.com' });
      tx.$queryRaw.mockResolvedValueOnce([{ id: 'event-1' }]);
      tx.event.findUniqueOrThrow.mockResolvedValue(futureEvent);
      tx.seat.count.mockResolvedValue(MAX_SEATS_PER_USER_PER_EVENT - 1);

      await expect(
        service.createHold('user-1', 'idem-1', {
          eventId: 'event-1',
          seatIds: ['seat-a', 'seat-b'],
        }),
      ).rejects.toThrow(ConflictException);
    });

    it('throws NotFoundException when seats are missing or belong to another event', async () => {
      tx.user.findUnique.mockResolvedValue({ name: 'M', email: 'm@e.com' });
      tx.event.findUniqueOrThrow.mockResolvedValue(futureEvent);
      tx.seat.count.mockResolvedValue(0);

      // Seat belongs to another event
      tx.$queryRaw
        .mockResolvedValueOnce([{ id: 'event-1' }])
        .mockResolvedValueOnce([
          { ...availableSeats[0], eventId: 'other-event' },
        ]);
      await expect(
        service.createHold('user-1', 'idem-1', {
          eventId: 'event-1',
          seatIds: ['seat-a'],
        }),
      ).rejects.toThrow(NotFoundException);

      // One of the requested seats does not exist
      tx.$queryRaw
        .mockResolvedValueOnce([{ id: 'event-1' }])
        .mockResolvedValueOnce([availableSeats[0]]);
      await expect(
        service.createHold('user-1', 'idem-1', {
          eventId: 'event-1',
          seatIds: ['seat-a', 'seat-missing'],
        }),
      ).rejects.toThrow(NotFoundException);
    });

    it('throws ConflictException when any requested seat is unavailable', async () => {
      tx.user.findUnique.mockResolvedValue({ name: 'M', email: 'm@e.com' });
      tx.$queryRaw
        .mockResolvedValueOnce([{ id: 'event-1' }])
        .mockResolvedValueOnce([
          { ...availableSeats[0], status: 'HELD', currentBookingId: 'other' },
        ]);
      tx.event.findUniqueOrThrow.mockResolvedValue(futureEvent);
      tx.seat.count.mockResolvedValue(0);

      await expect(
        service.createHold('user-1', 'idem-1', {
          eventId: 'event-1',
          seatIds: ['seat-a'],
        }),
      ).rejects.toThrow(ConflictException);
      expect(holdExpiryQueue.add).not.toHaveBeenCalled();
      expect(realtimeService.emitSeatsUpdated).not.toHaveBeenCalled();
    });

    it('throws ConflictException when seat updateMany updates fewer seats than requested', async () => {
      setupValidCreateFlow();
      tx.seat.updateMany.mockResolvedValue({ count: 1 });

      await expect(
        service.createHold('user-1', 'idem-1', {
          eventId: 'event-1',
          seatIds: ['seat-a', 'seat-b'],
        }),
      ).rejects.toThrow(ConflictException);
    });
  });

  describe('deleteHold', () => {
    it('throws NotFoundException when hold is not found', async () => {
      tx.$queryRaw.mockResolvedValueOnce([]);

      await expect(service.deleteHold('user-1', 'missing')).rejects.toThrow(
        NotFoundException,
      );
    });

    it('is a no-op when hold is already CANCELLED or EXPIRED', async () => {
      tx.$queryRaw.mockResolvedValueOnce([
        {
          id: 'hold-1',
          eventId: 'event-1',
          status: 'CANCELLED',
          expiresAt: new Date(),
        },
      ]);

      await expect(
        service.deleteHold('user-1', 'hold-1'),
      ).resolves.toBeUndefined();
      expect(tx.booking.update).not.toHaveBeenCalled();
      expect(holdExpiryQueue.remove).not.toHaveBeenCalled();
      expect(realtimeService.emitSeatsUpdated).not.toHaveBeenCalled();
    });

    it('throws ConflictException when trying to release a CONFIRMED booking', async () => {
      tx.$queryRaw.mockResolvedValueOnce([
        {
          id: 'hold-1',
          eventId: 'event-1',
          status: 'CONFIRMED',
          expiresAt: new Date(),
        },
      ]);

      await expect(service.deleteHold('user-1', 'hold-1')).rejects.toThrow(
        ConflictException,
      );
      expect(holdExpiryQueue.remove).not.toHaveBeenCalled();
      expect(realtimeService.emitSeatsUpdated).not.toHaveBeenCalled();
    });

    it('marks an active hold CANCELLED, releases held seats, and logs CANCELLED', async () => {
      tx.$queryRaw
        .mockResolvedValueOnce([
          {
            id: 'hold-1',
            eventId: 'event-1',
            status: 'PENDING',
            expiresAt: new Date(Date.now() + 60_000),
          },
        ])
        .mockResolvedValueOnce([{ id: 'seat-a' }, { id: 'seat-b' }]);
      tx.booking.update.mockResolvedValue({});
      tx.seat.updateMany.mockResolvedValue({ count: 2 });
      tx.bookingEvent.create.mockResolvedValue({});

      await service.deleteHold('user-1', 'hold-1');

      expect(tx.booking.update).toHaveBeenCalledWith({
        where: { id: 'hold-1' },
        data: { status: 'CANCELLED' },
      });
      expect(tx.seat.updateMany).toHaveBeenCalledWith({
        where: {
          id: { in: ['seat-a', 'seat-b'] },
          currentBookingId: 'hold-1',
          status: 'HELD',
        },
        data: { status: 'AVAILABLE', currentBookingId: null },
      });
      expect(tx.bookingEvent.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          bookingId: 'hold-1',
          action: 'CANCELLED',
        }),
      });
      expect(realtimeService.emitSeatsUpdated).toHaveBeenCalledWith(
        'event-1',
        ['seat-a', 'seat-b'],
        'AVAILABLE',
      );
      expect(holdExpiryQueue.remove).toHaveBeenCalledWith(
        holdExpiryJobId('hold-1'),
      );
    });

    it('marks an overdue PENDING hold EXPIRED instead of CANCELLED', async () => {
      tx.$queryRaw
        .mockResolvedValueOnce([
          {
            id: 'hold-1',
            eventId: 'event-1',
            status: 'PENDING',
            expiresAt: new Date(Date.now() - 5_000),
          },
        ])
        .mockResolvedValueOnce([{ id: 'seat-a' }]);
      tx.booking.update.mockResolvedValue({});
      tx.seat.updateMany.mockResolvedValue({ count: 1 });
      tx.bookingEvent.create.mockResolvedValue({});

      await service.deleteHold('user-1', 'hold-1');

      expect(tx.booking.update).toHaveBeenCalledWith({
        where: { id: 'hold-1' },
        data: { status: 'EXPIRED' },
      });
      expect(tx.bookingEvent.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          bookingId: 'hold-1',
          action: 'EXPIRED',
        }),
      });
      expect(realtimeService.emitSeatsUpdated).toHaveBeenCalledWith(
        'event-1',
        ['seat-a'],
        'AVAILABLE',
      );
      expect(holdExpiryQueue.remove).toHaveBeenCalledWith(
        holdExpiryJobId('hold-1'),
      );
    });

    it('logs and resolves if removing the expiry job from Redis fails', async () => {
      tx.$queryRaw
        .mockResolvedValueOnce([
          {
            id: 'hold-1',
            eventId: 'event-1',
            status: 'PENDING',
            expiresAt: new Date(Date.now() + 60_000),
          },
        ])
        .mockResolvedValueOnce([{ id: 'seat-a' }]);
      tx.booking.update.mockResolvedValue({});
      tx.seat.updateMany.mockResolvedValue({ count: 1 });
      tx.bookingEvent.create.mockResolvedValue({});
      const redisError = new Error('Redis unavailable');
      holdExpiryQueue.remove.mockRejectedValueOnce(redisError);
      const loggerSpy = vi
        .spyOn(Logger, 'error')
        .mockImplementation(() => undefined);

      await expect(
        service.deleteHold('user-1', 'hold-1'),
      ).resolves.toBeUndefined();

      expect(loggerSpy).toHaveBeenCalledWith(
        'Failed to remove expiry job for hold hold-1',
        redisError.stack,
        HoldsService.name,
      );
    });

    it('skips seat updateMany when the hold has no currently held seats', async () => {
      tx.$queryRaw
        .mockResolvedValueOnce([
          {
            id: 'hold-1',
            eventId: 'event-1',
            status: 'PENDING',
            expiresAt: new Date(Date.now() + 60_000),
          },
        ])
        .mockResolvedValueOnce([]);
      tx.booking.update.mockResolvedValue({});
      tx.bookingEvent.create.mockResolvedValue({});

      await service.deleteHold('user-1', 'hold-1');

      expect(tx.booking.update).toHaveBeenCalledWith({
        where: { id: 'hold-1' },
        data: { status: 'CANCELLED' },
      });
      expect(tx.seat.updateMany).not.toHaveBeenCalled();
      expect(realtimeService.emitSeatsUpdated).not.toHaveBeenCalled();
    });
  });

  describe('expireHold', () => {
    it('returns false without mutating when booking does not exist', async () => {
      tx.$queryRaw.mockResolvedValueOnce([]);

      await expect(service.expireHold('missing-hold')).resolves.toBe(false);
      expect(tx.booking.update).not.toHaveBeenCalled();
      expect(tx.seat.updateMany).not.toHaveBeenCalled();
      expect(tx.bookingEvent.create).not.toHaveBeenCalled();
      expect(realtimeService.emitSeatsUpdated).not.toHaveBeenCalled();
    });

    it.each(['CONFIRMED', 'CANCELLED', 'EXPIRED'] as const)(
      'returns false when booking is already %s',
      async (status) => {
        tx.$queryRaw.mockResolvedValueOnce([
          {
            id: 'hold-1',
            eventId: 'event-1',
            status,
            expiresAt: new Date(Date.now() - 5_000),
          },
        ]);

        await expect(service.expireHold('hold-1')).resolves.toBe(false);
        expect(tx.booking.update).not.toHaveBeenCalled();
        expect(tx.seat.updateMany).not.toHaveBeenCalled();
        expect(tx.bookingEvent.create).not.toHaveBeenCalled();
        expect(realtimeService.emitSeatsUpdated).not.toHaveBeenCalled();
      },
    );

    it('returns false when PENDING booking has not reached expiresAt yet', async () => {
      tx.$queryRaw.mockResolvedValueOnce([
        {
          id: 'hold-1',
          eventId: 'event-1',
          status: 'PENDING',
          expiresAt: new Date(Date.now() + 60_000),
        },
      ]);

      await expect(service.expireHold('hold-1')).resolves.toBe(false);
      expect(tx.booking.update).not.toHaveBeenCalled();
      expect(tx.seat.updateMany).not.toHaveBeenCalled();
      expect(tx.bookingEvent.create).not.toHaveBeenCalled();
      expect(realtimeService.emitSeatsUpdated).not.toHaveBeenCalled();
    });

    it('marks an overdue PENDING hold EXPIRED, releases its held seats, and logs EXPIRED', async () => {
      tx.$queryRaw
        .mockResolvedValueOnce([
          {
            id: 'hold-1',
            eventId: 'event-1',
            status: 'PENDING',
            expiresAt: new Date(Date.now() - 5_000),
          },
        ])
        .mockResolvedValueOnce([{ id: 'seat-a' }, { id: 'seat-b' }]);
      tx.booking.update.mockResolvedValue({});
      tx.seat.updateMany.mockResolvedValue({ count: 2 });
      tx.bookingEvent.create.mockResolvedValue({});

      await expect(service.expireHold('hold-1')).resolves.toBe(true);

      expect(tx.booking.update).toHaveBeenCalledWith({
        where: { id: 'hold-1' },
        data: { status: 'EXPIRED' },
      });
      expect(tx.seat.updateMany).toHaveBeenCalledWith({
        where: {
          id: { in: ['seat-a', 'seat-b'] },
          currentBookingId: 'hold-1',
          status: 'HELD',
        },
        data: { status: 'AVAILABLE', currentBookingId: null },
      });
      expect(tx.bookingEvent.create).toHaveBeenCalledWith({
        data: {
          bookingId: 'hold-1',
          action: 'EXPIRED',
          metadata: {
            seatIds: ['seat-a', 'seat-b'],
            expiredAt: expect.any(String),
          },
        },
      });
      expect(realtimeService.emitSeatsUpdated).toHaveBeenCalledWith(
        'event-1',
        ['seat-a', 'seat-b'],
        'AVAILABLE',
      );
    });

    it('marks an overdue PENDING hold EXPIRED and skips seat updateMany when no seats are held', async () => {
      tx.$queryRaw
        .mockResolvedValueOnce([
          {
            id: 'hold-1',
            eventId: 'event-1',
            status: 'PENDING',
            expiresAt: new Date(Date.now() - 5_000),
          },
        ])
        .mockResolvedValueOnce([]);
      tx.booking.update.mockResolvedValue({});
      tx.bookingEvent.create.mockResolvedValue({});

      await expect(service.expireHold('hold-1')).resolves.toBe(true);

      expect(tx.booking.update).toHaveBeenCalledWith({
        where: { id: 'hold-1' },
        data: { status: 'EXPIRED' },
      });
      expect(tx.seat.updateMany).not.toHaveBeenCalled();
      expect(realtimeService.emitSeatsUpdated).not.toHaveBeenCalled();
      expect(tx.bookingEvent.create).toHaveBeenCalledWith({
        data: {
          bookingId: 'hold-1',
          action: 'EXPIRED',
          metadata: {
            seatIds: [],
            expiredAt: expect.any(String),
          },
        },
      });
    });
  });

  describe('onModuleInit', () => {
    it('upserts the repeatable sweeper job scheduler outside test environment', async () => {
      await service.onModuleInit();

      expect(holdExpiryQueue.upsertJobScheduler).toHaveBeenCalledWith(
        HOLD_SWEEP_SCHEDULER_ID,
        { every: 60_000 },
        { name: HOLD_SWEEP_JOB_NAME, data: {} },
      );
    });

    it('uses configured HOLD_SWEEP_INTERVAL_SECONDS when registering the sweeper', async () => {
      configService.get.mockImplementation((key: string) => {
        if (key === 'NODE_ENV') return 'production';
        if (key === 'HOLD_TTL_SECONDS') return 600;
        if (key === 'HOLD_SWEEP_INTERVAL_SECONDS') return 3600;
        throw new Error(`Unexpected config key: ${key}`);
      });

      await service.onModuleInit();

      expect(holdExpiryQueue.upsertJobScheduler).toHaveBeenCalledWith(
        HOLD_SWEEP_SCHEDULER_ID,
        { every: 3_600_000 },
        { name: HOLD_SWEEP_JOB_NAME, data: {} },
      );
    });

    it('skips registering the sweeper job scheduler in test environment', async () => {
      configService.get.mockImplementation((key: string) => {
        if (key === 'NODE_ENV') return 'test';
        if (key === 'HOLD_TTL_SECONDS') return 600;
        throw new Error(`Unexpected config key: ${key}`);
      });

      await service.onModuleInit();

      expect(holdExpiryQueue.upsertJobScheduler).not.toHaveBeenCalled();
    });

    it('logs and resolves if upserting the sweeper job scheduler fails', async () => {
      const redisError = new Error('Redis unavailable');
      holdExpiryQueue.upsertJobScheduler.mockRejectedValueOnce(redisError);
      const loggerSpy = vi
        .spyOn(Logger, 'error')
        .mockImplementation(() => undefined);

      await expect(service.onModuleInit()).resolves.toBeUndefined();

      expect(loggerSpy).toHaveBeenCalledWith(
        'Failed to register hold expiry sweeper job scheduler',
        redisError.stack,
        HoldsService.name,
      );
    });
  });

  describe('sweepOverdueHolds', () => {
    it('queries oldest overdue PENDING holds up to batchSize and returns 0 when none exist', async () => {
      prisma.booking.findMany.mockResolvedValueOnce([]);
      const expireSpy = vi.spyOn(service, 'expireHold');

      await expect(service.sweepOverdueHolds()).resolves.toBe(0);

      expect(prisma.booking.findMany).toHaveBeenCalledWith({
        where: {
          status: 'PENDING',
          expiresAt: { lte: expect.any(Date) },
        },
        select: { id: true },
        orderBy: { expiresAt: 'asc' },
        take: HOLD_SWEEP_BATCH_SIZE,
      });
      expect(expireSpy).not.toHaveBeenCalled();
    });

    it('expires overdue holds and counts only bookings where expireHold returns true', async () => {
      prisma.booking.findMany.mockResolvedValueOnce([
        { id: 'hold-1' },
        { id: 'hold-2' },
        { id: 'hold-3' },
      ]);
      const expireSpy = vi
        .spyOn(service, 'expireHold')
        .mockResolvedValueOnce(true)
        .mockResolvedValueOnce(false)
        .mockResolvedValueOnce(true);

      await expect(service.sweepOverdueHolds(25)).resolves.toBe(2);

      expect(prisma.booking.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ take: 25 }),
      );
      expect(expireSpy.mock.calls).toEqual([
        ['hold-1'],
        ['hold-2'],
        ['hold-3'],
      ]);
    });

    it('isolates per-hold errors so remaining overdue holds still expire', async () => {
      prisma.booking.findMany.mockResolvedValueOnce([
        { id: 'hold-1' },
        { id: 'hold-2' },
        { id: 'hold-3' },
      ]);
      const dbError = new Error('deadlock or timeout');
      const expireSpy = vi
        .spyOn(service, 'expireHold')
        .mockResolvedValueOnce(true)
        .mockRejectedValueOnce(dbError)
        .mockResolvedValueOnce(true);
      const loggerSpy = vi
        .spyOn(Logger, 'error')
        .mockImplementation(() => undefined);

      await expect(service.sweepOverdueHolds()).resolves.toBe(2);

      expect(expireSpy).toHaveBeenCalledTimes(3);
      expect(loggerSpy).toHaveBeenCalledWith(
        'Failed to expire overdue hold hold-2 during sweep',
        dbError.stack,
        HoldsService.name,
      );
    });
  });
});
