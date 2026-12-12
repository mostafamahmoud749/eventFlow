import { Module } from '@nestjs/common';
import { HoldsService } from './holds.service.js';
import { HoldsController } from './holds.controller.js';

@Module({
  controllers: [HoldsController],
  providers: [HoldsService],
})
export class HoldsModule {}
