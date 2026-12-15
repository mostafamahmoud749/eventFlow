import { Module } from '@nestjs/common';
import { HoldsService } from './holds.service.js';
import { HoldsController } from './holds.controller.js';
import { IdempotencyModule } from '../idempotency/idempotency.module.js';

@Module({
  imports: [IdempotencyModule],
  controllers: [HoldsController],
  providers: [HoldsService],
})
export class HoldsModule {}
