import { Body, Controller, Post, UseGuards } from '@nestjs/common';
import { HoldsService } from './holds.service.js';
import { AuthGuard } from '../auth/guards/auth.guard.js';
import { ZodValidationPipe } from '../common/pipes/zod-validation.pipe.js';
import { createHoldSchema } from './dto/create-hold.dto.js';
import { CurrentUser } from '../auth/decorators/current-user.decorator.js';
import type { CreateHoldDto } from './dto/create-hold.dto.js';
import type { JwtPayload } from '../auth/types/jwt-payload.js';
import { IdempotencyKey } from '../common/decorators/idempotency-key.decorator.js';

@Controller('holds')
export class HoldsController {
  constructor(private readonly holdsService: HoldsService) {}

  @Post()
  @UseGuards(AuthGuard)
  createHold(
    @Body(new ZodValidationPipe(createHoldSchema)) dto: CreateHoldDto,
    @CurrentUser() user: JwtPayload,
    @IdempotencyKey() idempotencyKey: string,
  ) {
    return this.holdsService.createHold(user.sub, idempotencyKey, dto);
  }
}
