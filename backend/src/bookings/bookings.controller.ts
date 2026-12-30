import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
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
import { BookingsService } from './bookings.service.js';
import {
  bookingQuerySchema,
  type BookingQueryDto,
} from './dto/booking-query.dto.js';
import {
  createPaymentIntentSchema,
  type CreatePaymentIntentDto,
} from './dto/create-payment-intent.dto.js';
import {
  organizerBookingQuerySchema,
  type OrganizerBookingQueryDto,
} from './dto/organizer-booking-query.dto.js';

const bookingIdPipe = new ZodValidationPipe(
  normalizedUuidSchema('Invalid booking ID'),
);

@Controller('bookings')
export class BookingsController {
  constructor(private readonly bookingsService: BookingsService) {}

  @Get()
  @UseGuards(AuthGuard)
  getBookings(
    @CurrentUser() user: JwtPayload,
    @Query(new ZodValidationPipe(bookingQuerySchema)) dto: BookingQueryDto,
  ) {
    return this.bookingsService.getBookings(user.sub, dto);
  }

  @Get('manage')
  @UseGuards(AuthGuard, RolesGuard)
  @Roles('ORGANIZER', 'ADMIN')
  getManagedBookings(
    @CurrentUser() user: JwtPayload,
    @Query(new ZodValidationPipe(organizerBookingQuerySchema))
    dto: OrganizerBookingQueryDto,
  ) {
    return this.bookingsService.getManagedBookings(user, dto);
  }

  @Get(':id')
  @UseGuards(AuthGuard)
  getBooking(
    @CurrentUser() user: JwtPayload,
    @Param('id', bookingIdPipe) bookingId: string,
  ) {
    return this.bookingsService.getBooking(user, bookingId);
  }

  @Post(':id/payment-intent')
  @HttpCode(HttpStatus.OK)
  @UseGuards(AuthGuard)
  @Throttle({ default: { limit: 15, ttl: seconds(60) } })
  createPaymentIntent(
    @CurrentUser() user: JwtPayload,
    @Param('id', bookingIdPipe) bookingId: string,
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
