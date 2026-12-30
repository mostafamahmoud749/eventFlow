import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { Test, type TestingModule } from '@nestjs/testing';
import type { JwtPayload } from '../auth/types/jwt-payload.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { SeatsService } from '../seats/seats.service.js';
import { EventsService } from './events.service.js';
import { createPrismaError } from '../../test/utils/prisma-errors.js';
import { createTransactionMock } from '../../test/utils/prisma-mock.js';

function createPrismaMock() {
  const tx = {
    $queryRaw: vi.fn(),
    event: {
      create: vi.fn(),
      findUniqueOrThrow: vi.fn(),
      update: vi.fn(),
      delete: vi.fn(),
    },
    ticketClass: {
      createManyAndReturn: vi.fn(),
      update: vi.fn(),
    },
  };

  const prisma = {
    event: {
      findMany: vi.fn(),
      findUnique: vi.fn(),
    },
    $transaction: createTransactionMock(tx),
  };

  return { prisma, tx };
}

function makeEventRecord(overrides: Record<string, unknown> = {}) {
  const futureStart = new Date(Date.now() + 24 * 60 * 60 * 1000);
  const futureEnd = new Date(futureStart.getTime() + 3 * 60 * 60 * 1000);

  return {
    id: '550e8400-e29b-41d4-a716-446655440000',
    title: 'Cairo Jazz Night',
    slug: 'cairo-jazz-night-abc123',
    description: 'An evening of live jazz',
    coverImageUrl: null,
    doorsAt: null,
    startsAt: futureStart,
    endsAt: futureEnd,
    rows: 4,
    columns: 6,
    minPrice: '150.00',
    accessible: true,
    status: 'DRAFT',
    organizerId: 'org-1',
    categoryId: 'cat-1',
    venueId: 'venue-1',
    category: { id: 'cat-1', name: 'Music', slug: 'music' },
    venue: {
      id: 'venue-1',
      name: 'Opera House',
      area: 'Zamalek',
      city: 'Cairo',
    },
    organizer: { id: 'org-1', name: 'Organizer' },
    ticketClasses: [
      { id: 'std-tc', name: 'Standard', price: '150.00' },
      { id: 'vip-tc', name: 'VIP', price: '300.00' },
    ],
    ...overrides,
  };
}

describe('EventsService', () => {
  let service: EventsService;
  let prisma: ReturnType<typeof createPrismaMock>['prisma'];
  let tx: ReturnType<typeof createPrismaMock>['tx'];
  let seatsService: {
    generateGrid: ReturnType<typeof vi.fn>;
    regenerateGrid: ReturnType<typeof vi.fn>;
    seatSummary: ReturnType<typeof vi.fn>;
  };

  const organizer: JwtPayload = {
    sub: 'org-1',
    email: 'org@example.com',
    role: 'ORGANIZER',
  };

  const admin: JwtPayload = {
    sub: 'admin-1',
    email: 'admin@example.com',
    role: 'ADMIN',
  };

  beforeEach(async () => {
    const mocks = createPrismaMock();
    prisma = mocks.prisma;
    tx = mocks.tx;
    seatsService = {
      generateGrid: vi.fn().mockResolvedValue(undefined),
      regenerateGrid: vi.fn().mockResolvedValue(undefined),
      seatSummary: vi.fn().mockResolvedValue({
        total: 24,
        available: 24,
        held: 0,
        booked: 0,
      }),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        EventsService,
        { provide: PrismaService, useValue: prisma },
        { provide: SeatsService, useValue: seatsService },
      ],
    }).compile();

    service = module.get(EventsService);
  });

  describe('getEvents', () => {
    it('queries published events with filters/sorting and converts Decimal prices to numbers', async () => {
      prisma.event.findMany.mockResolvedValue([
        makeEventRecord({ status: 'PUBLISHED' }),
      ]);

      const result = await service.getEvents({
        sort: 'price-low',
        page: 2,
        limit: 10,
        city: 'Cairo',
        accessible: true,
      });

      expect(prisma.event.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            status: 'PUBLISHED',
            accessible: true,
            startsAt: { gte: expect.any(Date) },
            venue: {
              is: { city: { equals: 'Cairo', mode: 'insensitive' } },
            },
          }),
          orderBy: [{ minPrice: 'asc' }, { startsAt: 'asc' }],
          take: 10,
          skip: 10,
        }),
      );
      expect(result[0]?.minPrice).toBe(150);
      expect(result[0]?.ticketClasses[1]?.price).toBe(300);
    });

    it('uses explicit from/to date bounds instead of defaulting startsAt to now', async () => {
      prisma.event.findMany.mockResolvedValue([]);
      const from = new Date('2026-01-01T00:00:00.000Z');
      const to = new Date('2026-01-31T23:59:59.999Z');

      await service.getEvents({
        sort: 'recommended',
        page: 1,
        limit: 20,
        from,
        to,
      });

      expect(prisma.event.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            status: 'PUBLISHED',
            startsAt: { gte: from, lte: to },
          }),
        }),
      );
    });
  });

  describe('getEvent', () => {
    it('queries by id when given a UUID and by slug otherwise', async () => {
      const uuid = '550e8400-e29b-41d4-a716-446655440000';
      prisma.event.findUnique.mockResolvedValue(
        makeEventRecord({ status: 'PUBLISHED' }),
      );

      await service.getEvent(uuid);
      expect(prisma.event.findUnique).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: uuid, status: 'PUBLISHED' } }),
      );

      await service.getEvent('cairo-jazz-night');
      expect(prisma.event.findUnique).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { slug: 'cairo-jazz-night', status: 'PUBLISHED' },
        }),
      );
    });

    it('throws NotFoundException when event is not found', async () => {
      prisma.event.findUnique.mockResolvedValue(null);

      await expect(service.getEvent('missing-event')).rejects.toThrow(
        NotFoundException,
      );
    });
  });

  describe('getMyEvents & getMyEvent', () => {
    it('scopes results to organizerId for ORGANIZER but not for ADMIN', async () => {
      prisma.event.findMany.mockResolvedValue([]);

      await service.getMyEvents(organizer, { page: 1, limit: 20 });
      expect(prisma.event.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ organizerId: organizer.sub }),
        }),
      );

      await service.getMyEvents(admin, { page: 1, limit: 20 });
      const adminCall = prisma.event.findMany.mock.calls[1]?.[0] as {
        where: Record<string, unknown>;
      };
      expect(adminCall.where.organizerId).toBeUndefined();
    });

    it('returns event with seatSummary in getMyEvent and throws 404 when missing', async () => {
      const record = makeEventRecord();
      prisma.event.findUnique.mockResolvedValueOnce(record);

      const detail = await service.getMyEvent(organizer, record.id);
      expect(detail.seatSummary).toEqual({
        total: 24,
        available: 24,
        held: 0,
        booked: 0,
      });

      prisma.event.findUnique.mockResolvedValueOnce(null);
      await expect(service.getMyEvent(organizer, 'missing-id')).rejects.toThrow(
        NotFoundException,
      );
    });
  });

  describe('createEvent', () => {
    const createDto = {
      title: 'Cairo Jazz Night',
      description: 'Live jazz',
      startsAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
      endsAt: new Date(Date.now() + 27 * 60 * 60 * 1000),
      rows: 4,
      columns: 6,
      price: 150,
      vipPrice: 300,
      accessible: true,
      categoryId: 'cat-1',
      venueId: 'venue-1',
    };

    it('rejects a symbol-only title that cannot produce a slug', async () => {
      await expect(
        service.createEvent('org-1', { ...createDto, title: '!!!' }),
      ).rejects.toThrow(BadRequestException);
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('creates the event, Standard & VIP ticket classes, and generates the seat grid', async () => {
      const saved = makeEventRecord();
      tx.event.create.mockResolvedValue({ id: saved.id });
      tx.ticketClass.createManyAndReturn.mockResolvedValue([
        { id: 'std-tc', name: 'Standard' },
        { id: 'vip-tc', name: 'VIP' },
      ]);
      tx.event.findUniqueOrThrow.mockResolvedValue(saved);

      const result = await service.createEvent('org-1', createDto);

      expect(result.minPrice).toBe(150);
      expect(seatsService.generateGrid).toHaveBeenCalledWith(tx, {
        eventId: saved.id,
        rows: 4,
        columns: 6,
        vipClassId: 'vip-tc',
        standardClassId: 'std-tc',
      });
    });

    it('maps P2003 to BadRequestException and P2002 to ConflictException', async () => {
      tx.event.create.mockRejectedValueOnce(createPrismaError('P2003'));
      await expect(service.createEvent('org-1', createDto)).rejects.toThrow(
        BadRequestException,
      );

      tx.event.create.mockRejectedValueOnce(createPrismaError('P2002'));
      await expect(service.createEvent('org-1', createDto)).rejects.toThrow(
        ConflictException,
      );
    });
  });

  describe('updateEvent', () => {
    it('throws NotFoundException when event is not owned or missing', async () => {
      tx.$queryRaw.mockResolvedValue([]);

      await expect(
        service.updateEvent('event-1', organizer, { title: 'Updated' }),
      ).rejects.toThrow(NotFoundException);
    });

    it('throws ConflictException when updating a cancelled event', async () => {
      tx.$queryRaw.mockResolvedValue([{ id: 'event-1' }]);
      tx.event.findUniqueOrThrow.mockResolvedValue(
        makeEventRecord({ status: 'CANCELLED' }),
      );

      await expect(
        service.updateEvent('event-1', organizer, { title: 'Updated' }),
      ).rejects.toThrow(ConflictException);
    });

    it('throws ConflictException when changing layout or prices on a published event', async () => {
      tx.$queryRaw.mockResolvedValue([{ id: 'event-1' }]);
      tx.event.findUniqueOrThrow.mockResolvedValue(
        makeEventRecord({ status: 'PUBLISHED' }),
      );

      await expect(
        service.updateEvent('event-1', organizer, { price: 200 }),
      ).rejects.toThrow(ConflictException);
    });

    it('throws BadRequestException when endsAt is on or before startsAt', async () => {
      const existing = makeEventRecord();
      tx.$queryRaw.mockResolvedValue([{ id: existing.id }]);
      tx.event.findUniqueOrThrow.mockResolvedValue(existing);

      await expect(
        service.updateEvent(existing.id, organizer, {
          endsAt: existing.startsAt,
        }),
      ).rejects.toThrow(BadRequestException);
    });

    it('throws BadRequestException when updated VIP price is below Standard price', async () => {
      tx.$queryRaw.mockResolvedValue([{ id: 'event-1' }]);
      tx.event.findUniqueOrThrow.mockResolvedValue(makeEventRecord());

      await expect(
        service.updateEvent('event-1', organizer, { vipPrice: 100 }),
      ).rejects.toThrow(BadRequestException);
    });

    it('updates draft prices and regenerates the seat grid when rows or columns change', async () => {
      const existing = makeEventRecord();
      const updated = makeEventRecord({ rows: 5, minPrice: '180.00' });

      tx.$queryRaw.mockResolvedValue([{ id: existing.id }]);
      tx.event.findUniqueOrThrow
        .mockResolvedValueOnce(existing)
        .mockResolvedValueOnce(updated);
      tx.ticketClass.update.mockResolvedValue({});
      tx.event.update.mockResolvedValue({});

      const result = await service.updateEvent(existing.id, organizer, {
        rows: 5,
        price: 180,
      });

      expect(tx.ticketClass.update).toHaveBeenCalledWith({
        where: { eventId_name: { eventId: existing.id, name: 'Standard' } },
        data: { price: 180 },
      });
      expect(seatsService.regenerateGrid).toHaveBeenCalledWith(tx, {
        eventId: existing.id,
        rows: 5,
        columns: 6,
        vipClassId: 'vip-tc',
        standardClassId: 'std-tc',
      });
      expect(result.rows).toBe(5);
    });
  });

  describe('publishEvent, cancelEvent & deleteEvent', () => {
    it('publishes a valid draft event', async () => {
      const draft = makeEventRecord({ status: 'DRAFT' });
      const published = makeEventRecord({ status: 'PUBLISHED' });
      tx.$queryRaw.mockResolvedValue([{ id: draft.id }]);
      tx.event.findUniqueOrThrow.mockResolvedValue(draft);
      tx.event.update.mockResolvedValue(published);

      const result = await service.publishEvent(draft.id, organizer);

      expect(result.status).toBe('PUBLISHED');
      expect(tx.event.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: draft.id },
          data: { status: 'PUBLISHED' },
        }),
      );
    });

    it('rejects publishing when prerequisites fail or event is already published', async () => {
      tx.$queryRaw.mockResolvedValue([{ id: 'event-1' }]);

      tx.event.findUniqueOrThrow.mockResolvedValueOnce(
        makeEventRecord({ venueId: null }),
      );
      await expect(service.publishEvent('event-1', organizer)).rejects.toThrow(
        BadRequestException,
      );

      tx.event.findUniqueOrThrow.mockResolvedValueOnce(
        makeEventRecord({ description: null }),
      );
      await expect(service.publishEvent('event-1', organizer)).rejects.toThrow(
        BadRequestException,
      );

      tx.event.findUniqueOrThrow.mockResolvedValueOnce(
        makeEventRecord({ startsAt: new Date(Date.now() - 60_000) }),
      );
      await expect(service.publishEvent('event-1', organizer)).rejects.toThrow(
        BadRequestException,
      );

      tx.event.findUniqueOrThrow.mockResolvedValueOnce(
        makeEventRecord({ status: 'PUBLISHED' }),
      );
      await expect(service.publishEvent('event-1', organizer)).rejects.toThrow(
        ConflictException,
      );
    });

    it('cancels a published event and rejects cancelling a draft event', async () => {
      tx.$queryRaw.mockResolvedValue([{ id: 'event-1' }]);
      tx.event.findUniqueOrThrow.mockResolvedValueOnce(
        makeEventRecord({ status: 'PUBLISHED' }),
      );
      tx.event.update.mockResolvedValue(
        makeEventRecord({ status: 'CANCELLED' }),
      );

      const cancelled = await service.cancelEvent('event-1', organizer);
      expect(cancelled.status).toBe('CANCELLED');

      tx.event.findUniqueOrThrow.mockResolvedValueOnce(
        makeEventRecord({ status: 'DRAFT' }),
      );
      await expect(service.cancelEvent('event-1', organizer)).rejects.toThrow(
        ConflictException,
      );
    });

    it('deletes a draft event and rejects deleting a published event', async () => {
      tx.$queryRaw.mockResolvedValue([{ id: 'event-1' }]);
      tx.event.findUniqueOrThrow.mockResolvedValueOnce(
        makeEventRecord({ status: 'DRAFT' }),
      );
      tx.event.delete.mockResolvedValue({});

      await expect(
        service.deleteEvent('event-1', organizer),
      ).resolves.toBeUndefined();
      expect(tx.event.delete).toHaveBeenCalledWith({
        where: { id: 'event-1' },
      });

      tx.event.findUniqueOrThrow.mockResolvedValueOnce(
        makeEventRecord({ status: 'PUBLISHED' }),
      );
      await expect(service.deleteEvent('event-1', organizer)).rejects.toThrow(
        ConflictException,
      );
    });
  });
});
