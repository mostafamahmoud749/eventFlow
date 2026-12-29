import { Module } from '@nestjs/common';
import { BullModule } from '@nestjs/bullmq';
import { ConfigService } from '@nestjs/config';
import { createIORedisClient, RedisConnection } from 'bullmq';
import { Redis } from 'ioredis';
import { AppController } from './app.controller.js';
import { AppService } from './app.service.js';
import { ConfigModule } from './config/config.module.js';
import type { Env } from './config/env.schema.js';
import { PrismaModule } from './prisma/prisma.module.js';
import { AuthModule } from './auth/auth.module.js';
import { CategoriesModule } from './categories/categories.module.js';
import { VenuesModule } from './venues/venues.module.js';
import { EventsModule } from './events/events.module.js';
import { SeatsModule } from './seats/seats.module.js';
import { HoldsModule } from './holds/holds.module.js';
import { IdempotencyModule } from './idempotency/idempotency.module.js';
import { PaymentModule } from './payment/payment.module.js';
import { BookingsModule } from './bookings/bookings.module.js';

@Module({
  imports: [
    ConfigModule,
    BullModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService<Env, true>) => {
        RedisConnection.clientFactory ??= (opts) =>
          createIORedisClient(new Redis(opts));

        return {
          connection: {
            host: config.get('REDIS_HOST', { infer: true }),
            port: config.get('REDIS_PORT', { infer: true }),
          },
        };
      },
    }),
    PrismaModule,
    AuthModule,
    CategoriesModule,
    VenuesModule,
    EventsModule,
    SeatsModule,
    HoldsModule,
    IdempotencyModule,
    PaymentModule,
    BookingsModule,
  ],
  controllers: [AppController],
  providers: [AppService],
})
export class AppModule {}
