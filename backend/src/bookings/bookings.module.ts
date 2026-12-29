import { Module } from '@nestjs/common';
import { IdempotencyModule } from '../idempotency/idempotency.module.js';
import { PaymentModule } from '../payment/payment.module.js';
import { BookingsService } from './bookings.service.js';
import { BookingsController } from './bookings.controller.js';

@Module({
  imports: [IdempotencyModule, PaymentModule],
  controllers: [BookingsController],
  providers: [BookingsService],
})
export class BookingsModule {}
