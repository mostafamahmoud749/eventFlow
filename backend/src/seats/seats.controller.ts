import { Controller } from '@nestjs/common';
import { SeatsService } from './seats.service.js';

@Controller('seats')
export class SeatsController {
  constructor(private readonly seatsService: SeatsService) {}
}
