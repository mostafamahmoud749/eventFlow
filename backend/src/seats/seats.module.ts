import { Module } from '@nestjs/common';
import { SeatsService } from './seats.service.js';
import { SeatsController } from './seats.controller.js';

@Module({
  controllers: [SeatsController],
  providers: [SeatsService],
  exports: [SeatsService],
})
export class SeatsModule {}
