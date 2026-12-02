import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import type { createCategoryDto } from './dto/create-category.dto.js';
import { Prisma } from '../generated/prisma/client.js';
import { slugify } from '../common/utils/slugify.js';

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
    const slug = slugify(name);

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

  async deleteCategory(id: string) {
    try {
      await this.prisma.category.delete({ where: { id } });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError) {
        if (error.code === 'P2025')
          throw new NotFoundException('Category not found');
        if (error.code === 'P2003')
          throw new ConflictException(
            'Category is used by events and cannot be deleted',
          );
      }
      Logger.warn(error);
      throw error;
    }
  }
}
