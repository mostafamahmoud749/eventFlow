import { Controller } from '@nestjs/common';
import { HoldsService } from './holds.service.js';

@Controller('holds')
export class HoldsController {
  constructor(private readonly holdsService: HoldsService) {}
}
