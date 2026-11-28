import type { VenueQueryDto } from './dto/venue-query.dto.js';
import { Controller, Get, Param, ParseUUIDPipe, Query } from '@nestjs/common';
import { VenuesService } from './venues.service.js';
import { ZodValidationPipe } from '../common/pipes/zod-validation.pipe.js';
import { venueQuerySchema } from './dto/venue-query.dto.js';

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
  getVenue(@Param('id', ParseUUIDPipe) id: string) {
    return this.venuesService.getVenue(id);
  }
}
