import { Controller, Get, Param, ParseUUIDPipe } from '@nestjs/common';
import { SeatsService } from './seats.service.js';
import { ZodValidationPipe } from '../common/pipes/zod-validation.pipe.js';
import { idOrSlugSchema } from '../events/dto/id-or-slug.dto.js';

@Controller('events/:eventId/seats')
export class SeatsController {
  constructor(private readonly seatsService: SeatsService) {}

  @Get()
  getSeats(@Param('eventId', new ZodValidationPipe(idOrSlugSchema)) eventIdOrSlug: string) {
    return this.seatsService.getSeats(eventIdOrSlug);
  }
}
