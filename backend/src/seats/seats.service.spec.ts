import { NotFoundException } from '@nestjs/common';
import { Test, type TestingModule } from '@nestjs/testing';
import type { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { SeatsService } from './seats.service.js';

function createPrismaMock() {
  return {
    seat: {
      groupBy: vi.fn(),
    },
    event: {
      findUnique: vi.fn(),
    },
  };
}

describe('SeatsService', () => {
  let service: SeatsService;
  let prisma: ReturnType<typeof createPrismaMock>;

  beforeEach(async () => {
    prisma = createPrismaMock();

    const module: TestingModule = await Test.createTestingModule({
      providers: [SeatsService, { provide: PrismaService, useValue: prisma }],
    }).compile();

    service = module.get(SeatsService);
  });

  describe('generateGrid', () => {
    it('creates rows*columns seats with first 2 rows as VIP and remaining rows as Standard', async () => {
      const tx = {
        seat: {
          createMany: vi.fn().mockResolvedValue({ count: 6 }),
        },
      };

      await service.generateGrid(tx as unknown as Prisma.TransactionClient, {
        eventId: 'event-1',
        rows: 3,
        columns: 2,
        vipClassId: 'vip-tc',
        standardClassId: 'std-tc',
      });

      expect(tx.seat.createMany).toHaveBeenCalledWith({
        data: [
          { eventId: 'event-1', row: 'A', number: 1, ticketClassId: 'vip-tc' },
          { eventId: 'event-1', row: 'A', number: 2, ticketClassId: 'vip-tc' },
          { eventId: 'event-1', row: 'B', number: 1, ticketClassId: 'vip-tc' },
          { eventId: 'event-1', row: 'B', number: 2, ticketClassId: 'vip-tc' },
          { eventId: 'event-1', row: 'C', number: 1, ticketClassId: 'std-tc' },
          { eventId: 'event-1', row: 'C', number: 2, ticketClassId: 'std-tc' },
        ],
      });
    });
  });

  describe('regenerateGrid', () => {
    it('deletes existing event seats and generates the new grid', async () => {
      const tx = {
        seat: {
          deleteMany: vi.fn().mockResolvedValue({ count: 4 }),
          createMany: vi.fn().mockResolvedValue({ count: 2 }),
        },
      };

      await service.regenerateGrid(tx as unknown as Prisma.TransactionClient, {
        eventId: 'event-1',
        rows: 1,
        columns: 2,
        vipClassId: 'vip-tc',
        standardClassId: 'std-tc',
      });

      expect(tx.seat.deleteMany).toHaveBeenCalledWith({
        where: { eventId: 'event-1' },
      });
      expect(tx.seat.createMany).toHaveBeenCalledTimes(1);
      expect(tx.seat.deleteMany.mock.invocationCallOrder[0]).toBeLessThan(
        tx.seat.createMany.mock.invocationCallOrder[0]!,
      );
    });
  });

  describe('seatSummary', () => {
    it('aggregates counts per seat status and defaults missing statuses to zero', async () => {
      prisma.seat.groupBy.mockResolvedValue([
        { status: 'AVAILABLE', _count: { _all: 8 } },
        { status: 'BOOKED', _count: { _all: 2 } },
      ]);

      await expect(service.seatSummary('event-1')).resolves.toEqual({
        total: 10,
        available: 8,
        held: 0,
        booked: 2,
      });
    });
  });

  describe('getSeats', () => {
    const validUuid = '550e8400-e29b-41d4-a716-446655440000';

    const eventWithSeats = {
      id: validUuid,
      rows: 2,
      columns: 2,
      status: 'PUBLISHED',
      ticketClasses: [
        { id: 'std-tc', name: 'Standard', price: '100.00' },
        { id: 'vip-tc', name: 'VIP', price: '250.00' },
      ],
      seats: [
        {
          id: 's-1',
          row: 'A',
          number: 1,
          status: 'AVAILABLE',
          ticketClassId: 'vip-tc',
        },
        {
          id: 's-2',
          row: 'A',
          number: 2,
          status: 'HELD',
          ticketClassId: 'vip-tc',
        },
        {
          id: 's-3',
          row: 'C',
          number: 1,
          status: 'BOOKED',
          ticketClassId: 'std-tc',
        },
      ],
    };

    it('looks up by id for UUIDs and returns formatted seats, tiers, prices, and summary', async () => {
      prisma.event.findUnique.mockResolvedValue(eventWithSeats);

      const result = await service.getSeats(validUuid);

      expect(prisma.event.findUnique).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: validUuid, status: 'PUBLISHED' },
        }),
      );
      expect(result).toEqual({
        eventId: validUuid,
        rows: 2,
        columns: 2,
        seatSummary: { total: 3, available: 1, held: 1, booked: 1 },
        ticketClasses: [
          { id: 'std-tc', name: 'Standard', price: 100 },
          { id: 'vip-tc', name: 'VIP', price: 250 },
        ],
        seats: [
          {
            id: 's-1',
            row: 'A',
            number: 1,
            label: 'A1',
            ticketClassId: 'vip-tc',
            tier: 'VIP',
            price: 250,
            status: 'AVAILABLE',
          },
          {
            id: 's-2',
            row: 'A',
            number: 2,
            label: 'A2',
            ticketClassId: 'vip-tc',
            tier: 'VIP',
            price: 250,
            status: 'HELD',
          },
          {
            id: 's-3',
            row: 'C',
            number: 1,
            label: 'C1',
            ticketClassId: 'std-tc',
            tier: 'Standard',
            price: 100,
            status: 'BOOKED',
          },
        ],
      });
    });

    it('looks up by slug when parameter is not a UUID', async () => {
      prisma.event.findUnique.mockResolvedValue(eventWithSeats);

      await service.getSeats('cairo-jazz-night');

      expect(prisma.event.findUnique).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { slug: 'cairo-jazz-night', status: 'PUBLISHED' },
        }),
      );
    });

    it('throws NotFoundException when published event is not found', async () => {
      prisma.event.findUnique.mockResolvedValue(null);

      await expect(service.getSeats('missing-slug')).rejects.toThrow(
        NotFoundException,
      );
    });
  });
});
