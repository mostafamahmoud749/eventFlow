import type { createCategoryDto } from './dto/create-category.dto.js';
import { Body, Controller, Get, Post, UseGuards } from '@nestjs/common';
import { CategoriesService } from './categories.service.js';
import { AuthGuard } from '../auth/guards/auth.guard.js';
import { RolesGuard } from '../auth/guards/roles.guard.js';
import { Roles } from '../auth/decorators/roles.decorator.js';
import { ZodValidationPipe } from '../common/pipes/zod-validation.pipe.js';
import { createCategorySchema } from './dto/create-category.dto.js';

@Controller('categories')
export class CategoriesController {
  constructor(private readonly categoriesService: CategoriesService) {}

  @Get()
  getCategories() {
    return this.categoriesService.getCategories()
  }

  @Post()
  @UseGuards(AuthGuard,RolesGuard)
  @Roles('ADMIN')
  createCategory(@Body(new ZodValidationPipe(createCategorySchema)) dto:createCategoryDto) {
    return this.categoriesService.createCategory(dto)
  }
}
