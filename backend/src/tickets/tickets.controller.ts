import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  UseGuards,
} from '@nestjs/common';
import { seconds, Throttle } from '@nestjs/throttler';
import { CurrentUser } from '../auth/decorators/current-user.decorator.js';
import { Roles } from '../auth/decorators/roles.decorator.js';
import { AuthGuard } from '../auth/guards/auth.guard.js';
import { RolesGuard } from '../auth/guards/roles.guard.js';
import type { JwtPayload } from '../auth/types/jwt-payload.js';
import { IdempotencyKey } from '../common/decorators/idempotency-key.decorator.js';
import { normalizedUuidSchema } from '../common/dto/uuid.dto.js';
import { ZodValidationPipe } from '../common/pipes/zod-validation.pipe.js';
import {
  checkInTicketSchema,
  type CheckInTicketDto,
} from './dto/check-in-ticket.dto.js';
import { TicketsService } from './tickets.service.js';

const eventIdPipe = new ZodValidationPipe(
  normalizedUuidSchema('Invalid event ID'),
);

@Controller('events/:eventId/check-in')
@UseGuards(AuthGuard, RolesGuard)
@Roles('ORGANIZER', 'ADMIN')
export class TicketsController {
  constructor(private readonly ticketsService: TicketsService) {}

  @Post()
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 120, ttl: seconds(60) } })
  checkIn(
    @Param('eventId', eventIdPipe) eventId: string,
    @CurrentUser() user: JwtPayload,
    @IdempotencyKey() idempotencyKey: string,
    @Body(new ZodValidationPipe(checkInTicketSchema)) dto: CheckInTicketDto,
  ) {
    return this.ticketsService.checkIn(dto, eventId, user, idempotencyKey);
  }

  @Get('stats')
  getCheckInStats(
    @Param('eventId', eventIdPipe) eventId: string,
    @CurrentUser() user: JwtPayload,
  ) {
    return this.ticketsService.getCheckInStats(eventId, user);
  }
}
