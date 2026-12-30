import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { seconds, Throttle } from '@nestjs/throttler';
import { HoldsService } from './holds.service.js';
import { AuthGuard } from '../auth/guards/auth.guard.js';
import { ZodValidationPipe } from '../common/pipes/zod-validation.pipe.js';
import { normalizedUuidSchema } from '../common/dto/uuid.dto.js';
import { createHoldSchema } from './dto/create-hold.dto.js';
import { CurrentUser } from '../auth/decorators/current-user.decorator.js';
import type { CreateHoldDto } from './dto/create-hold.dto.js';
import type { JwtPayload } from '../auth/types/jwt-payload.js';
import { IdempotencyKey } from '../common/decorators/idempotency-key.decorator.js';
import { holdQuerySchema } from './dto/hold-query.dto.js';
import type { HoldQueryDto } from './dto/hold-query.dto.js';

@Controller('holds')
export class HoldsController {
  constructor(private readonly holdsService: HoldsService) {}

  @Get()
  @UseGuards(AuthGuard)
  getHolds(
    @CurrentUser() user: JwtPayload,
    @Query(new ZodValidationPipe(holdQuerySchema)) dto: HoldQueryDto,
  ) {
    return this.holdsService.getHolds(user.sub, dto);
  }

  @Get(':id')
  @UseGuards(AuthGuard)
  getHold(
    @CurrentUser() user: JwtPayload,
    @Param('id', new ZodValidationPipe(normalizedUuidSchema('Invalid hold ID')))
    holdId: string,
  ) {
    return this.holdsService.getHold(user.sub, holdId);
  }

  @Post()
  @UseGuards(AuthGuard)
  @Throttle({ default: { limit: 30, ttl: seconds(60) } })
  createHold(
    @Body(new ZodValidationPipe(createHoldSchema)) dto: CreateHoldDto,
    @CurrentUser() user: JwtPayload,
    @IdempotencyKey() idempotencyKey: string,
  ) {
    return this.holdsService.createHold(user.sub, idempotencyKey, dto);
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @UseGuards(AuthGuard)
  deleteHold(
    @CurrentUser() user: JwtPayload,
    @Param('id', new ZodValidationPipe(normalizedUuidSchema('Invalid hold ID')))
    holdId: string,
  ) {
    return this.holdsService.deleteHold(user.sub, holdId);
  }
}
