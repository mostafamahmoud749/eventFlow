import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { HOLD_EXPIRY_QUEUE } from '../holds/holds.constants.js';
import { IdempotencyModule } from '../idempotency/idempotency.module.js';
import { PaymentModule } from '../payment/payment.module.js';
import { RealtimeModule } from '../realtime/realtime.module.js';
import { BookingsService } from './bookings.service.js';
import { BookingsController } from './bookings.controller.js';
import { StripeWebhookController } from './stripe-webhook.controller.js';
import { TicketsModule } from '../tickets/tickets.module.js';

@Module({
  imports: [
    IdempotencyModule,
    TicketsModule,
    PaymentModule,
    RealtimeModule,
    BullModule.registerQueue({ name: HOLD_EXPIRY_QUEUE }),
  ],
  controllers: [BookingsController, StripeWebhookController],
  providers: [BookingsService],
})
export class BookingsModule {}
