import { Module } from '@nestjs/common';
import { EventsService } from './events.service.js';
import { EventsController } from './events.controller.js';
import { SeatsModule } from '../seats/seats.module.js';

@Module({
  controllers: [EventsController],
  providers: [EventsService],
  imports: [SeatsModule],
})
export class EventsModule {}
