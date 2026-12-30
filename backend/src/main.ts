import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from './app.module.js';
import type { Env } from './config/env.schema.js';
import { createHelmetMiddleware, setupSwagger } from './docs/swagger.js';
import { RedisIoAdapter } from './realtime/redis-io.adapter.js';

async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    rawBody: true,
  });
  const config = app.get<ConfigService<Env, true>>(ConfigService);
  const logger = new Logger('Bootstrap');

  const nodeEnv = config.get('NODE_ENV', { infer: true });
  const port = config.get('PORT', { infer: true });
  const swaggerEnabled = config.get('SWAGGER_ENABLED', { infer: true });
  const corsOrigins = config
    .get('CORS_ORIGIN', { infer: true })
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);

  app.set('trust proxy', 1);
  app.use(createHelmetMiddleware({ swaggerEnabled }));

  app.enableCors({
    origin: corsOrigins,
    methods: ['GET', 'POST', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization', 'Idempotency-Key'],
    maxAge: 600,
  });

  const swagger = setupSwagger(app, config);

  const redisIoAdapter = new RedisIoAdapter(app, {
    corsOrigins,
    redisHost: config.get('REDIS_HOST', { infer: true }),
    redisPort: config.get('REDIS_PORT', { infer: true }),
  });

  try {
    await redisIoAdapter.connectToRedis();
    logger.log('Socket.IO Redis adapter connected');
  } catch (error) {
    const message = `Failed to connect Socket.IO Redis adapter: ${
      error instanceof Error ? error.message : String(error)
    }`;
    if (nodeEnv === 'production') {
      logger.error(message);
      throw error;
    }
    logger.warn(`${message}. Falling back to in-memory Socket.IO adapter.`);
  }

  app.useWebSocketAdapter(redisIoAdapter);
  app.enableShutdownHooks();

  try {
    await app.listen(port);
  } catch (error) {
    await redisIoAdapter.dispose();
    throw error;
  }

  logger.log(`API listening on port ${port}`);
  logger.log(`CORS allowed origins: ${corsOrigins.join(', ')}`);
  if (swagger.enabled) {
    logger.log(
      `OpenAPI docs available at http://localhost:${port}${swagger.docsPath} (JSON: ${swagger.jsonPath})`,
    );
  }
}

await bootstrap();
