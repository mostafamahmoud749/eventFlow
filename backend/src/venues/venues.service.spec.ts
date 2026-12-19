import { ConflictException, NotFoundException } from '@nestjs/common';
import { Test, type TestingModule } from '@nestjs/testing';
import { PrismaService } from '../prisma/prisma.service.js';
import { VenuesService } from './venues.service.js';
import { createPrismaError } from '../../test/utils/prisma-errors.js';

function createPrismaMock() {
  return {
    venue: {
      findMany: vi.fn(),
      findUnique: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      delete: vi.fn(),
    },
  };
}

describe('VenuesService', () => {
  let service: VenuesService;
  let prisma: ReturnType<typeof createPrismaMock>;

  const sampleVenue = {
    id: 'venue-1',
    name: 'Cairo Opera House',
    street: 'Gezira St',
    area: 'Zamalek',
    city: 'Cairo',
    country: 'Egypt',
  };

  beforeEach(async () => {
    prisma = createPrismaMock();

    const module: TestingModule = await Test.createTestingModule({
      providers: [VenuesService, { provide: PrismaService, useValue: prisma }],
    }).compile();

    service = module.get(VenuesService);
  });

  describe('getVenues', () => {
    it('omits optional filters when only page is provided', async () => {
      prisma.venue.findMany.mockResolvedValue([sampleVenue]);

      await service.getVenues({ page: 1 });

      expect(prisma.venue.findMany).toHaveBeenCalledWith({
        where: {},
        orderBy: { name: 'asc' },
        take: 20,
        skip: 0,
      });
    });

    it('applies pagination and optional filters', async () => {
      prisma.venue.findMany.mockResolvedValue([sampleVenue]);

      const result = await service.getVenues({
        page: 2,
        city: 'Cairo',
        area: 'Zamalek',
        search: 'Opera',
      });

      expect(result).toEqual([sampleVenue]);
      expect(prisma.venue.findMany).toHaveBeenCalledWith({
        where: {
          city: { equals: 'Cairo', mode: 'insensitive' },
          area: { equals: 'Zamalek', mode: 'insensitive' },
          OR: [
            { name: { contains: 'Opera', mode: 'insensitive' } },
            { area: { contains: 'Opera', mode: 'insensitive' } },
            { street: { contains: 'Opera', mode: 'insensitive' } },
          ],
        },
        orderBy: { name: 'asc' },
        take: 20,
        skip: 20,
      });
    });
  });

  describe('getVenue', () => {
    it('returns the venue when found', async () => {
      prisma.venue.findUnique.mockResolvedValue(sampleVenue);

      await expect(service.getVenue('venue-1')).resolves.toEqual(sampleVenue);
    });

    it('throws NotFoundException when venue does not exist', async () => {
      prisma.venue.findUnique.mockResolvedValue(null);

      await expect(service.getVenue('missing-id')).rejects.toThrow(
        NotFoundException,
      );
    });
  });

  describe('createVenue', () => {
    it('creates and returns the venue', async () => {
      const dto = {
        name: 'Cairo Opera House',
        city: 'Cairo',
        country: 'Egypt',
      };
      prisma.venue.create.mockResolvedValue(sampleVenue);

      await expect(service.createVenue(dto)).resolves.toEqual(sampleVenue);
      expect(prisma.venue.create).toHaveBeenCalledWith({ data: dto });
    });
  });

  describe('updateVenue', () => {
    it('updates and returns the venue', async () => {
      const updated = { ...sampleVenue, name: 'Main Hall' };
      prisma.venue.update.mockResolvedValue(updated);

      await expect(
        service.updateVenue('venue-1', { name: 'Main Hall' }),
      ).resolves.toEqual(updated);
      expect(prisma.venue.update).toHaveBeenCalledWith({
        where: { id: 'venue-1' },
        data: { name: 'Main Hall' },
      });
    });

    it('throws NotFoundException when venue does not exist (P2025)', async () => {
      prisma.venue.update.mockRejectedValue(createPrismaError('P2025'));

      await expect(
        service.updateVenue('missing-id', { name: 'Main Hall' }),
      ).rejects.toThrow(NotFoundException);
    });
  });

  describe('deleteVenue', () => {
    it('deletes the venue by id', async () => {
      prisma.venue.delete.mockResolvedValue(sampleVenue);

      await expect(service.deleteVenue('venue-1')).resolves.toBeUndefined();
      expect(prisma.venue.delete).toHaveBeenCalledWith({
        where: { id: 'venue-1' },
      });
    });

    it('throws NotFoundException when venue does not exist (P2025)', async () => {
      prisma.venue.delete.mockRejectedValue(createPrismaError('P2025'));

      await expect(service.deleteVenue('missing-id')).rejects.toThrow(
        NotFoundException,
      );
    });

    it('throws ConflictException when venue is referenced by events (P2003)', async () => {
      prisma.venue.delete.mockRejectedValue(createPrismaError('P2003'));

      await expect(service.deleteVenue('used-id')).rejects.toThrow(
        ConflictException,
      );
    });
  });
});
