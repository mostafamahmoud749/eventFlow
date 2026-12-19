import { RolesGuard } from '../auth/guards/roles.guard.js';
import { AuthGuard } from '../auth/guards/auth.guard.js';
import type { VenueQueryDto } from './dto/venue-query.dto.js';
import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { VenuesService } from './venues.service.js';
import { ZodValidationPipe } from '../common/pipes/zod-validation.pipe.js';
import { normalizedUuidSchema } from '../common/dto/uuid.dto.js';
import { venueQuerySchema } from './dto/venue-query.dto.js';
import { Roles } from '../auth/decorators/roles.decorator.js';
import { createVenueSchema } from './dto/create-venue.dto.js';
import type { CreateVenueDto } from './dto/create-venue.dto.js';
import { updateVenueSchema } from './dto/update-venue.dto.js';
import type { UpdateVenueDto } from './dto/update-venue.dto.js';

const venueIdPipe = new ZodValidationPipe(
  normalizedUuidSchema('Invalid venue ID'),
);

@Controller('venues')
export class VenuesController {
  constructor(private readonly venuesService: VenuesService) {}

  @Get()
  getVenues(
    @Query(new ZodValidationPipe(venueQuerySchema)) dto: VenueQueryDto,
  ) {
    return this.venuesService.getVenues(dto);
  }

  @Get(':id')
  getVenue(@Param('id', venueIdPipe) id: string) {
    return this.venuesService.getVenue(id);
  }

  @Post()
  @UseGuards(AuthGuard, RolesGuard)
  @Roles('ADMIN')
  createVenue(
    @Body(new ZodValidationPipe(createVenueSchema)) dto: CreateVenueDto,
  ) {
    return this.venuesService.createVenue(dto);
  }

  @Patch(':id')
  @UseGuards(AuthGuard, RolesGuard)
  @Roles('ADMIN')
  updateVenue(
    @Param('id', venueIdPipe) id: string,
    @Body(new ZodValidationPipe(updateVenueSchema)) dto: UpdateVenueDto,
  ) {
    return this.venuesService.updateVenue(id, dto);
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @UseGuards(AuthGuard, RolesGuard)
  @Roles('ADMIN')
  deleteVenue(@Param('id', venueIdPipe) id: string) {
    return this.venuesService.deleteVenue(id);
  }
}
