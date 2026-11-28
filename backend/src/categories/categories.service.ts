import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import type { createCategoryDto } from './dto/create-category.dto.js';
import { Prisma } from '../generated/prisma/client.js';

@Injectable()
export class CategoriesService {
  constructor(private readonly prisma: PrismaService) {}

  async getCategories() {
    return this.prisma.category.findMany({
      select: {
        id: true,
        name: true,
        slug: true,
      },
      orderBy: { name: 'asc' },
    });
  }

  async createCategory(dto: createCategoryDto) {
    const { name } = dto;
    const slug = name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '');

    if (!slug) {
      throw new BadRequestException(
        'Category name must contain letters or numbers',
      );
    }

    try {
      return await this.prisma.category.create({
        data: {
          name,
          slug,
        },
        select: { id: true, name: true, slug: true },
      });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      )
        throw new ConflictException('Category already exists!');
      Logger.warn(error);
      throw error;
    }
  }
}
