import {
  ConflictException,
  HttpStatus,
  UnprocessableEntityException,
} from '@nestjs/common';
import { Test, type TestingModule } from '@nestjs/testing';
import { PrismaService } from '../prisma/prisma.service.js';
import { IdempotencyService } from './idempotency.service.js';
import { createPrismaError } from '../../test/utils/prisma-errors.js';
import { createTransactionMock } from '../../test/utils/prisma-mock.js';

function createPrismaMock() {
  const tx = {
    idempotencyRecord: {
      updateMany: vi.fn(),
    },
  };

  const prisma = {
    idempotencyRecord: {
      create: vi.fn(),
      findUnique: vi.fn(),
      updateMany: vi.fn(),
      deleteMany: vi.fn(),
    },
    $transaction: createTransactionMock(tx),
  };

  return { prisma, tx };
}

describe('IdempotencyService', () => {
  let service: IdempotencyService;
  let prisma: ReturnType<typeof createPrismaMock>['prisma'];
  let tx: ReturnType<typeof createPrismaMock>['tx'];

  const baseParams = {
    userId: 'user-1',
    key: 'idem-key-1',
    endpoint: 'POST /holds',
    payload: { eventId: 'event-1', seatIds: ['seat-a', 'seat-b'] },
    statusCode: HttpStatus.CREATED,
  };

  beforeEach(async () => {
    const mocks = createPrismaMock();
    prisma = mocks.prisma;
    tx = mocks.tx;

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        IdempotencyService,
        { provide: PrismaService, useValue: prisma },
      ],
    }).compile();

    service = module.get(IdempotencyService);
  });

  describe('hashPayload', () => {
    it('produces the same hash regardless of object key order and ignores undefined', () => {
      const hashA = service.hashPayload({
        b: 2,
        a: { y: true, x: 1, skipped: undefined },
      });
      const hashB = service.hashPayload({
        a: { x: 1, y: true },
        b: 2,
      });

      expect(hashA).toBe(hashB);
      expect(hashA).toHaveLength(64); // SHA-256 hex digest
    });

    it('produces different hashes when array order or values change', () => {
      const hashA = service.hashPayload({ seatIds: ['seat-a', 'seat-b'] });
      const hashB = service.hashPayload({ seatIds: ['seat-b', 'seat-a'] });

      expect(hashA).not.toBe(hashB);
    });
  });

  describe('execute', () => {
    it('claims PROCESSING, runs handler in a transaction, marks COMPLETED, and returns replayed=false', async () => {
      prisma.idempotencyRecord.create.mockResolvedValue({ id: 'rec-1' });
      tx.idempotencyRecord.updateMany.mockResolvedValue({ count: 1 });

      const responseData = { id: 'hold-1', status: 'PENDING' };
      const handler = vi.fn().mockResolvedValue(responseData);

      const result = await service.execute(baseParams, handler);

      expect(result).toEqual({
        data: responseData,
        statusCode: HttpStatus.CREATED,
        replayed: false,
      });
      expect(handler).toHaveBeenCalledTimes(1);
      expect(prisma.$transaction).toHaveBeenCalledTimes(1);
      expect(tx.idempotencyRecord.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            id: 'rec-1',
            status: 'PROCESSING',
          }),
          data: expect.objectContaining({
            status: 'COMPLETED',
            statusCode: HttpStatus.CREATED,
            responseBody: responseData,
            lockedUntil: null,
          }),
        }),
      );
    });

    it('replays cached response without calling handler when key is already COMPLETED with same payload', async () => {
      const cachedBody = { id: 'hold-1', status: 'PENDING' };
      prisma.idempotencyRecord.create.mockRejectedValue(
        createPrismaError('P2002'),
      );
      prisma.idempotencyRecord.findUnique.mockResolvedValue({
        id: 'rec-1',
        requestHash: service.hashPayload(baseParams.payload),
        status: 'COMPLETED',
        statusCode: HttpStatus.CREATED,
        responseBody: cachedBody,
        lockedUntil: null,
        expiresAt: new Date(Date.now() + 60_000),
      });

      const handler = vi.fn();

      const result = await service.execute(baseParams, handler);

      expect(result).toEqual({
        data: cachedBody,
        statusCode: HttpStatus.CREATED,
        replayed: true,
      });
      expect(handler).not.toHaveBeenCalled();
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('throws 422 UnprocessableEntityException when same key is reused with a different payload', async () => {
      prisma.idempotencyRecord.create.mockRejectedValue(
        createPrismaError('P2002'),
      );
      prisma.idempotencyRecord.findUnique.mockResolvedValue({
        id: 'rec-1',
        requestHash: service.hashPayload({
          eventId: 'event-1',
          seatIds: ['seat-different'],
        }),
        status: 'COMPLETED',
        statusCode: HttpStatus.CREATED,
        responseBody: { id: 'hold-1' },
        lockedUntil: null,
        expiresAt: new Date(Date.now() + 60_000),
      });

      const handler = vi.fn();

      await expect(service.execute(baseParams, handler)).rejects.toThrow(
        UnprocessableEntityException,
      );
      expect(handler).not.toHaveBeenCalled();
    });

    it('throws 409 ConflictException when an identical request is already in-flight', async () => {
      prisma.idempotencyRecord.create.mockRejectedValue(
        createPrismaError('P2002'),
      );
      prisma.idempotencyRecord.findUnique.mockResolvedValue({
        id: 'rec-1',
        requestHash: service.hashPayload(baseParams.payload),
        status: 'PROCESSING',
        statusCode: null,
        responseBody: null,
        lockedUntil: new Date(Date.now() + 30_000),
        expiresAt: new Date(Date.now() + 60_000),
      });

      const handler = vi.fn();

      await expect(service.execute(baseParams, handler)).rejects.toThrow(
        ConflictException,
      );
      expect(handler).not.toHaveBeenCalled();
    });

    it('takes over an expired PROCESSING lease and completes the request', async () => {
      const staleLock = new Date(Date.now() - 5_000);
      prisma.idempotencyRecord.create.mockRejectedValue(
        createPrismaError('P2002'),
      );
      prisma.idempotencyRecord.findUnique.mockResolvedValue({
        id: 'rec-1',
        requestHash: service.hashPayload(baseParams.payload),
        status: 'PROCESSING',
        statusCode: null,
        responseBody: null,
        lockedUntil: staleLock,
        expiresAt: new Date(Date.now() + 60_000),
      });
      prisma.idempotencyRecord.updateMany.mockResolvedValue({ count: 1 });
      tx.idempotencyRecord.updateMany.mockResolvedValue({ count: 1 });

      const handler = vi.fn().mockResolvedValue({ id: 'hold-recovered' });

      const result = await service.execute(baseParams, handler);

      expect(result).toEqual({
        data: { id: 'hold-recovered' },
        statusCode: HttpStatus.CREATED,
        replayed: false,
      });
      expect(prisma.idempotencyRecord.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            id: 'rec-1',
            status: 'PROCESSING',
            lockedUntil: staleLock,
          },
        }),
      );
      expect(handler).toHaveBeenCalledTimes(1);
    });

    it('deletes the PROCESSING claim and rethrows when handler fails', async () => {
      prisma.idempotencyRecord.create.mockResolvedValue({ id: 'rec-1' });
      prisma.idempotencyRecord.deleteMany.mockResolvedValue({ count: 1 });

      const handler = vi
        .fn()
        .mockRejectedValue(new ConflictException('Seat unavailable'));

      await expect(service.execute(baseParams, handler)).rejects.toThrow(
        'Seat unavailable',
      );
      expect(prisma.idempotencyRecord.deleteMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            id: 'rec-1',
            status: 'PROCESSING',
          }),
        }),
      );
    });

    it('cleans up an expired idempotency record and retries successfully', async () => {
      prisma.idempotencyRecord.create
        .mockRejectedValueOnce(createPrismaError('P2002'))
        .mockResolvedValueOnce({ id: 'rec-2' });
      prisma.idempotencyRecord.findUnique.mockResolvedValue({
        id: 'rec-expired',
        requestHash: 'old-hash',
        status: 'COMPLETED',
        statusCode: HttpStatus.CREATED,
        responseBody: { id: 'old-hold' },
        lockedUntil: null,
        expiresAt: new Date(Date.now() - 1_000),
      });
      prisma.idempotencyRecord.deleteMany.mockResolvedValue({ count: 1 });
      tx.idempotencyRecord.updateMany.mockResolvedValue({ count: 1 });

      const handler = vi.fn().mockResolvedValue({ id: 'new-hold' });

      const result = await service.execute(baseParams, handler);

      expect(prisma.idempotencyRecord.deleteMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ id: 'rec-expired' }),
        }),
      );
      expect(result).toEqual({
        data: { id: 'new-hold' },
        statusCode: HttpStatus.CREATED,
        replayed: false,
      });
    });

    it('throws ConflictException when the PROCESSING lease is lost before commit', async () => {
      prisma.idempotencyRecord.create.mockResolvedValue({ id: 'rec-1' });
      tx.idempotencyRecord.updateMany.mockResolvedValue({ count: 0 });
      prisma.idempotencyRecord.deleteMany.mockResolvedValue({ count: 0 });

      const handler = vi.fn().mockResolvedValue({ id: 'hold-1' });

      await expect(service.execute(baseParams, handler)).rejects.toThrow(
        ConflictException,
      );
    });
  });

  describe('executeExternal', () => {
    it('claims PROCESSING, runs handler outside a DB transaction, and marks COMPLETED', async () => {
      prisma.idempotencyRecord.create.mockResolvedValue({ id: 'rec-ext-1' });
      prisma.idempotencyRecord.updateMany.mockResolvedValue({ count: 1 });

      const responseData = { clientSecret: 'pi_1_secret_abc' };
      const handler = vi.fn().mockResolvedValue(responseData);

      const result = await service.executeExternal(
        {
          ...baseParams,
          endpoint: 'POST /bookings/b-1/payment-intent',
          statusCode: HttpStatus.OK,
        },
        handler,
      );

      expect(result).toEqual({
        data: responseData,
        statusCode: HttpStatus.OK,
        replayed: false,
      });
      expect(handler).toHaveBeenCalledTimes(1);
      expect(prisma.$transaction).not.toHaveBeenCalled();
      expect(prisma.idempotencyRecord.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            id: 'rec-ext-1',
            status: 'PROCESSING',
          }),
          data: expect.objectContaining({
            status: 'COMPLETED',
            statusCode: HttpStatus.OK,
            responseBody: responseData,
            lockedUntil: null,
          }),
        }),
      );
    });

    it('replays cached response without calling handler when already COMPLETED', async () => {
      const cached = { clientSecret: 'pi_cached_secret' };
      prisma.idempotencyRecord.create.mockRejectedValue(
        createPrismaError('P2002'),
      );
      prisma.idempotencyRecord.findUnique.mockResolvedValue({
        id: 'rec-ext-1',
        requestHash: service.hashPayload(baseParams.payload),
        status: 'COMPLETED',
        statusCode: HttpStatus.OK,
        responseBody: cached,
        lockedUntil: null,
        expiresAt: new Date(Date.now() + 60_000),
      });

      const handler = vi.fn();

      const result = await service.executeExternal(
        { ...baseParams, statusCode: HttpStatus.OK },
        handler,
      );

      expect(result).toEqual({
        data: cached,
        statusCode: HttpStatus.OK,
        replayed: true,
      });
      expect(handler).not.toHaveBeenCalled();
    });

    it('releases the PROCESSING claim and rethrows when external handler fails', async () => {
      prisma.idempotencyRecord.create.mockResolvedValue({ id: 'rec-ext-2' });
      prisma.idempotencyRecord.deleteMany.mockResolvedValue({ count: 1 });

      const handler = vi
        .fn()
        .mockRejectedValue(new ConflictException('Hold expired'));

      await expect(
        service.executeExternal(baseParams, handler),
      ).rejects.toThrow('Hold expired');
      expect(prisma.idempotencyRecord.deleteMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            id: 'rec-ext-2',
            status: 'PROCESSING',
          }),
        }),
      );
    });
  });
});
