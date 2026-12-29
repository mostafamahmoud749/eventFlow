import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  UseGuards,
} from '@nestjs/common';
import { CurrentUser } from '../auth/decorators/current-user.decorator.js';
import { AuthGuard } from '../auth/guards/auth.guard.js';
import type { JwtPayload } from '../auth/types/jwt-payload.js';
import { IdempotencyKey } from '../common/decorators/idempotency-key.decorator.js';
import { normalizedUuidSchema } from '../common/dto/uuid.dto.js';
import { ZodValidationPipe } from '../common/pipes/zod-validation.pipe.js';
import { BookingsService } from './bookings.service.js';
import {
  createPaymentIntentSchema,
  type CreatePaymentIntentDto,
} from './dto/create-payment-intent.dto.js';

@Controller('bookings')
export class BookingsController {
  constructor(private readonly bookingsService: BookingsService) {}

  @Post(':id/payment-intent')
  @HttpCode(HttpStatus.OK)
  @UseGuards(AuthGuard)
  createPaymentIntent(
    @CurrentUser() user: JwtPayload,
    @Param(
      'id',
      new ZodValidationPipe(normalizedUuidSchema('Invalid booking ID')),
    )
    bookingId: string,
    @IdempotencyKey() idempotencyKey: string,
    @Body(new ZodValidationPipe(createPaymentIntentSchema))
    dto: CreatePaymentIntentDto,
  ) {
    return this.bookingsService.createPaymentIntent(
      user.sub,
      bookingId,
      idempotencyKey,
      dto,
    );
  }
}
