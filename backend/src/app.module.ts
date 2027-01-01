import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { BullModule } from '@nestjs/bullmq';
import { ConfigService } from '@nestjs/config';
import { seconds, ThrottlerModule } from '@nestjs/throttler';
import { createIORedisClient, RedisConnection } from 'bullmq';
import { Redis } from 'ioredis';
import { AppController } from './app.controller.js';
import { AppService } from './app.service.js';
import { HttpThrottlerGuard } from './common/throttler/http-throttler.guard.js';
import { RedisThrottlerModule } from './common/throttler/redis-throttler.module.js';
import { RedisThrottlerStorage } from './common/throttler/redis-throttler.storage.js';
import { ConfigModule } from './config/config.module.js';
import type { Env } from './config/env.schema.js';
import { getRedisConnectionConfig } from './config/redis-config.js';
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
import { RealtimeModule } from './realtime/realtime.module.js';
import { TicketsModule } from './tickets/tickets.module.js';

@Module({
  imports: [
    ConfigModule,
    ThrottlerModule.forRootAsync({
      imports: [RedisThrottlerModule],
      inject: [RedisThrottlerStorage],
      useFactory: (storage: RedisThrottlerStorage) => ({
        throttlers: [
          {
            name: 'default',
            ttl: seconds(60),
            limit: 100,
          },
        ],
        storage,
      }),
    }),
    BullModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService<Env, true>) => {
        RedisConnection.clientFactory ??= (opts) =>
          createIORedisClient(new Redis(opts));

        return {
          connection: getRedisConnectionConfig(config),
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
    RealtimeModule,
    TicketsModule,
  ],
  controllers: [AppController],
  providers: [
    AppService,
    {
      provide: APP_GUARD,
      useClass: HttpThrottlerGuard,
    },
  ],
})
export class AppModule {}
