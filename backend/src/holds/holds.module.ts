import { Module } from '@nestjs/common';
import { HoldsService } from './holds.service.js';
import { HoldsController } from './holds.controller.js';
import { IdempotencyModule } from '../idempotency/idempotency.module.js';
import { RealtimeModule } from '../realtime/realtime.module.js';
import { BullModule } from '@nestjs/bullmq';
import { HOLD_EXPIRY_QUEUE } from './holds.constants.js';
import { HoldExpiryProcessor } from './hold-expiry.processor.js';

@Module({
  imports: [
    IdempotencyModule,
    RealtimeModule,
    BullModule.registerQueue({
      name: HOLD_EXPIRY_QUEUE,
      defaultJobOptions: {
        attempts: 3,
        backoff: { type: 'exponential', delay: 1000 },
        removeOnComplete: true,
        removeOnFail: { count: 1000 },
      },
    }),
  ],
  controllers: [HoldsController],
  providers: [HoldsService, HoldExpiryProcessor],
})
export class HoldsModule {}
