import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { Test, type TestingModule } from '@nestjs/testing';
import { PrismaService } from '../prisma/prisma.service.js';
import { CategoriesService } from './categories.service.js';
import { createPrismaError } from '../../test/utils/prisma-errors.js';

function createPrismaMock() {
  return {
    category: {
      findMany: vi.fn(),
      create: vi.fn(),
      delete: vi.fn(),
    },
  };
}

describe('CategoriesService', () => {
  let service: CategoriesService;
  let prisma: ReturnType<typeof createPrismaMock>;

  beforeEach(async () => {
    prisma = createPrismaMock();

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        CategoriesService,
        { provide: PrismaService, useValue: prisma },
      ],
    }).compile();

    service = module.get(CategoriesService);
  });

  describe('getCategories', () => {
    it('returns categories ordered by name ascending', async () => {
      const categories = [
        { id: 'cat-1', name: 'Comedy', slug: 'comedy' },
        { id: 'cat-2', name: 'Music', slug: 'music' },
      ];
      prisma.category.findMany.mockResolvedValue(categories);

      await expect(service.getCategories()).resolves.toEqual(categories);
      expect(prisma.category.findMany).toHaveBeenCalledWith({
        select: { id: true, name: true, slug: true },
        orderBy: { name: 'asc' },
      });
    });
  });

  describe('createCategory', () => {
    it('generates a slug and creates the category', async () => {
      const created = { id: 'cat-1', name: 'Live Music', slug: 'live-music' };
      prisma.category.create.mockResolvedValue(created);

      await expect(
        service.createCategory({ name: 'Live Music' }),
      ).resolves.toEqual(created);
      expect(prisma.category.create).toHaveBeenCalledWith({
        data: { name: 'Live Music', slug: 'live-music' },
        select: { id: true, name: true, slug: true },
      });
    });

    it('throws BadRequestException when name produces an empty slug', async () => {
      await expect(service.createCategory({ name: '!!!' })).rejects.toThrow(
        BadRequestException,
      );
      expect(prisma.category.create).not.toHaveBeenCalled();
    });

    it('throws ConflictException on duplicate category (P2002)', async () => {
      prisma.category.create.mockRejectedValue(createPrismaError('P2002'));

      await expect(
        service.createCategory({ name: 'Music' }),
      ).rejects.toThrow(ConflictException);
    });
  });

  describe('deleteCategory', () => {
    it('deletes the category by id', async () => {
      prisma.category.delete.mockResolvedValue({ id: 'cat-1' });

      await expect(service.deleteCategory('cat-1')).resolves.toBeUndefined();
      expect(prisma.category.delete).toHaveBeenCalledWith({
        where: { id: 'cat-1' },
      });
    });

    it('throws NotFoundException when category does not exist (P2025)', async () => {
      prisma.category.delete.mockRejectedValue(createPrismaError('P2025'));

      await expect(service.deleteCategory('missing-id')).rejects.toThrow(
        NotFoundException,
      );
    });

    it('throws ConflictException when category is referenced by events (P2003)', async () => {
      prisma.category.delete.mockRejectedValue(createPrismaError('P2003'));

      await expect(service.deleteCategory('used-id')).rejects.toThrow(
        ConflictException,
      );
    });
  });
});
