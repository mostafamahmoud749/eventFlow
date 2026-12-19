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
import { EventsService } from './events.service.js';
import { ZodValidationPipe } from '../common/pipes/zod-validation.pipe.js';
import { normalizedUuidSchema } from '../common/dto/uuid.dto.js';
import { eventQuerySchema } from './dto/event-query.dto.js';
import type { EventQueryDto } from './dto/event-query.dto.js';
import { idOrSlugSchema } from './dto/id-or-slug.dto.js';
import { AuthGuard } from '../auth/guards/auth.guard.js';
import { RolesGuard } from '../auth/guards/roles.guard.js';
import { Roles } from '../auth/decorators/roles.decorator.js';
import type { OrganizerEventQueryDto } from './dto/organizer-event-query.dto.js';
import { organizerEventQuerySchema } from './dto/organizer-event-query.dto.js';
import { CurrentUser } from '../auth/decorators/current-user.decorator.js';
import type { JwtPayload } from '../auth/types/jwt-payload.js';
import type { CreateEventDto } from './dto/create-event.dto.js';
import { createEventSchema } from './dto/create-event.dto.js';
import { updateEventSchema } from './dto/update-event.dto.js';
import type { UpdateEventDto } from './dto/update-event.dto.js';

const eventIdPipe = new ZodValidationPipe(
  normalizedUuidSchema('Invalid event ID'),
);

@Controller('events')
export class EventsController {
  constructor(private readonly eventsService: EventsService) {}

  @Get()
  getEvents(
    @Query(new ZodValidationPipe(eventQuerySchema)) dto: EventQueryDto,
  ) {
    return this.eventsService.getEvents(dto);
  }

  @Get('manage')
  @UseGuards(AuthGuard, RolesGuard)
  @Roles('ADMIN', 'ORGANIZER')
  getMyEvents(
    @CurrentUser() user: JwtPayload,
    @Query(new ZodValidationPipe(organizerEventQuerySchema))
    dto: OrganizerEventQueryDto,
  ) {
    return this.eventsService.getMyEvents(user, dto);
  }

  @Get('manage/:id')
  @UseGuards(AuthGuard, RolesGuard)
  @Roles('ADMIN', 'ORGANIZER')
  getMyEvent(
    @CurrentUser() user: JwtPayload,
    @Param('id', eventIdPipe) eventId: string,
  ) {
    return this.eventsService.getMyEvent(user, eventId);
  }

  @Get(':idOrSlug')
  getEvent(
    @Param('idOrSlug', new ZodValidationPipe(idOrSlugSchema)) idOrSlug: string,
  ) {
    return this.eventsService.getEvent(idOrSlug);
  }

  @Post()
  @UseGuards(AuthGuard, RolesGuard)
  @Roles('ORGANIZER', 'ADMIN')
  createEvent(
    @CurrentUser() user: JwtPayload,
    @Body(new ZodValidationPipe(createEventSchema)) dto: CreateEventDto,
  ) {
    return this.eventsService.createEvent(user.sub, dto);
  }

  @Patch(':id')
  @UseGuards(AuthGuard, RolesGuard)
  @Roles('ORGANIZER', 'ADMIN')
  updateEvent(
    @Param('id', eventIdPipe) id: string,
    @CurrentUser() user: JwtPayload,
    @Body(new ZodValidationPipe(updateEventSchema)) dto: UpdateEventDto,
  ) {
    return this.eventsService.updateEvent(id, user, dto);
  }

  @Patch(':id/publish')
  @UseGuards(AuthGuard, RolesGuard)
  @Roles('ORGANIZER', 'ADMIN')
  publishEvent(
    @Param('id', eventIdPipe) id: string,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.eventsService.publishEvent(id, user);
  }

  @Patch(':id/cancel')
  @UseGuards(AuthGuard, RolesGuard)
  @Roles('ORGANIZER', 'ADMIN')
  cancelEvent(
    @Param('id', eventIdPipe) id: string,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.eventsService.cancelEvent(id, user);
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @UseGuards(AuthGuard, RolesGuard)
  @Roles('ORGANIZER', 'ADMIN')
  deleteEvent(
    @Param('id', eventIdPipe) id: string,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.eventsService.deleteEvent(id, user);
  }
}
