import { Module } from '@nestjs/common';
import { AppController } from './app.controller.js';
import { AppService } from './app.service.js';
import { ConfigModule } from './config/config.module.js';
import { PrismaModule } from './prisma/prisma.module.js';
import { AuthModule } from './auth/auth.module.js';
import { CategoriesModule } from './categories/categories.module.js';
import { VenuesModule } from './venues/venues.module.js';
import { EventsModule } from './events/events.module.js';
import { SeatsModule } from './seats/seats.module.js';
import { HoldsModule } from './holds/holds.module.js';

@Module({
  imports: [
    ConfigModule,
    PrismaModule,
    AuthModule,
    CategoriesModule,
    VenuesModule,
    EventsModule,
    SeatsModule,
    HoldsModule,
  ],
  controllers: [AppController],
  providers: [AppService],
})
export class AppModule {}
