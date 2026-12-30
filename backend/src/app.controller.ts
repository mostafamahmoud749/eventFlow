import { Controller, Get } from '@nestjs/common';
import { AppService, type HealthCheckResponse } from './app.service.js';

@Controller()
export class AppController {
  constructor(private readonly appService: AppService) {}

  @Get('health')
  getHealth(): Promise<HealthCheckResponse> {
    return this.appService.checkHealth();
  }
}
