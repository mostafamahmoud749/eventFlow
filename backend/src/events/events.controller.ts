import { Controller, Get, Param, Query } from '@nestjs/common';
import { EventsService } from './events.service.js';
import { ZodValidationPipe } from '../common/pipes/zod-validation.pipe.js';
import { eventQuerySchema } from './dto/event-query.dto.js';
import type { EventQueryDto } from './dto/event-query.dto.js';
import { idOrSlugSchema } from './dto/id-or-slug.dto.js';

@Controller('events')
export class EventsController {
  constructor(private readonly eventsService: EventsService) {}

  @Get()
  getEvents(
    @Query(new ZodValidationPipe(eventQuerySchema)) dto: EventQueryDto,
  ) {
    return this.eventsService.getEvents(dto);
  }

  @Get(':idOrSlug')
  getEvent(
    @Param('idOrSlug', new ZodValidationPipe(idOrSlugSchema)) idOrSlug: string,
  ) {
    return this.eventsService.getEvent(idOrSlug);
  }
}
