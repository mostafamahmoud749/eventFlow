import { Module } from '@nestjs/common';
import {
  ConfigModule as NestConfigModule,
  ConfigService,
} from '@nestjs/config';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test, type TestingModule } from '@nestjs/testing';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { ConfigModule } from '../src/config/config.module.js';
import { validateEnv, type Env } from '../src/config/env.schema.js';
import { createHelmetMiddleware, setupSwagger } from '../src/docs/swagger.js';

function getCspDirective(cspHeader: string, directive: string): string {
  return (
    cspHeader
      .split(';')
      .map((part) => part.trim())
      .find((part) => part.startsWith(`${directive} `)) ?? ''
  );
}

function hasKeyDeep(value: unknown, targetKey: string): boolean {
  if (Array.isArray(value)) {
    return value.some((item) => hasKeyDeep(item, targetKey));
  }
  if (value !== null && typeof value === 'object') {
    for (const [key, entry] of Object.entries(value)) {
      if (key === targetKey || hasKeyDeep(entry, targetKey)) {
        return true;
      }
    }
  }
  return false;
}

async function createConfiguredApp(
  swaggerEnabledEnv: 'true' | 'false',
): Promise<NestExpressApplication> {
  @Module({
    imports: [
      NestConfigModule.forRoot({
        isGlobal: true,
        validate: (rawConfig) =>
          validateEnv({ ...rawConfig, SWAGGER_ENABLED: swaggerEnabledEnv }),
      }),
    ],
    exports: [NestConfigModule],
  })
  class TestConfigModule {}

  const moduleFixture: TestingModule = await Test.createTestingModule({
    imports: [AppModule],
  })
    .overrideModule(ConfigModule)
    .useModule(TestConfigModule)
    .compile();

  const app = moduleFixture.createNestApplication<NestExpressApplication>({
    rawBody: true,
  });
  const config = app.get<ConfigService<Env, true>>(ConfigService);
  const swaggerEnabled = config.get('SWAGGER_ENABLED', { infer: true });

  app.set('trust proxy', 1);
  app.use(createHelmetMiddleware({ swaggerEnabled }));
  setupSwagger(app, config);

  await app.init();
  return app;
}

describe('OpenAPI / Swagger Docs (e2e)', () => {
  describe('when SWAGGER_ENABLED=true', () => {
    let app: NestExpressApplication;

    beforeAll(async () => {
      app = await createConfiguredApp('true');
    });

    afterAll(async () => {
      if (app) {
        await app.close();
      }
    });

    it('GET /docs serves Swagger UI HTML with compatible CSP and Helmet headers', async () => {
      const server = app.getHttpServer() as App;
      const res = await request(server).get('/docs').expect(200);

      expect(res.headers['content-type']).toMatch(/text\/html/);
      expect(res.text).toContain('<div id="swagger-ui"></div>');
      expect(res.text).toContain('EventFlow API Docs');
      expect(res.text).toContain('/docs/swagger-ui-bundle.js');
      expect(res.text).toContain('/docs/swagger-ui-init.js');

      // Helmet baseline headers remain active on /docs
      expect(res.headers['x-content-type-options']).toBe('nosniff');
      expect(res.headers['x-frame-options']).toBe('SAMEORIGIN');

      // Swagger-compatible CSP allows Swagger UI inline styles/scripts and data images
      const csp = String(res.headers['content-security-policy'] ?? '');
      expect(getCspDirective(csp, 'script-src')).toContain("'self'");
      expect(getCspDirective(csp, 'script-src')).toContain("'unsafe-inline'");
      expect(getCspDirective(csp, 'style-src')).toContain("'unsafe-inline'");
      expect(getCspDirective(csp, 'img-src')).toContain('data:');
      expect(csp).not.toContain('upgrade-insecure-requests');
    });

    it('GET /docs/ and Swagger static assets return 200', async () => {
      const server = app.getHttpServer() as App;

      const trailingSlashRes = await request(server).get('/docs/').expect(200);
      expect(trailingSlashRes.headers['content-type']).toMatch(/text\/html/);
      expect(trailingSlashRes.text).toContain('<div id="swagger-ui"></div>');

      const initJsRes = await request(server)
        .get('/docs/swagger-ui-init.js')
        .expect(200);
      expect(initJsRes.headers['content-type']).toMatch(/javascript/);
      expect(initJsRes.text).toContain('SwaggerUIBundle');

      const cssRes = await request(server)
        .get('/docs/swagger-ui.css')
        .expect(200);
      expect(cssRes.headers['content-type']).toMatch(/text\/css/);
    });

    it('GET /docs-json returns valid OpenAPI 3.1.0 JSON with all routes, security, and strict CSP', async () => {
      const server = app.getHttpServer() as App;
      const res = await request(server).get('/docs-json').expect(200);

      expect(res.headers['content-type']).toMatch(/application\/json/);
      expect(res.headers['x-content-type-options']).toBe('nosniff');
      const csp = String(res.headers['content-security-policy'] ?? '');
      expect(getCspDirective(csp, 'script-src')).toBe("script-src 'self'");

      const spec = res.body as {
        openapi: string;
        info: { title: string; version: string };
        paths: Record<string, Record<string, unknown>>;
        components: {
          securitySchemes: Record<string, unknown>;
          parameters: Record<string, unknown>;
          headers: Record<string, unknown>;
          schemas: Record<string, unknown>;
        };
      };

      expect(spec.openapi).toBe('3.1.0');
      expect(spec.info.title).toBe('EventFlow API');
      expect(hasKeyDeep(spec, '$schema')).toBe(false);

      expect(spec.components.securitySchemes).toHaveProperty('bearerAuth');
      expect(spec.components.parameters).toHaveProperty('IdempotencyKeyHeader');
      expect(spec.components.parameters).toHaveProperty(
        'StripeSignatureHeader',
      );
      expect(spec.components.headers).toHaveProperty('X-RateLimit-Limit');
      expect(spec.components.headers).toHaveProperty('Retry-After');

      expect(spec.paths['/health']).toHaveProperty('get');
      expect(spec.paths['/auth/register']).toHaveProperty('post');
      expect(spec.paths['/holds']).toHaveProperty('post');
      expect(spec.paths['/bookings/{id}/payment-intent']).toHaveProperty(
        'post',
      );
      expect(spec.paths['/webhooks/stripe']).toHaveProperty('post');
    });

    it('keeps strict default Helmet CSP on API routes like GET /health', async () => {
      const server = app.getHttpServer() as App;
      const res = await request(server).get('/health').expect(200);

      expect(res.headers['x-content-type-options']).toBe('nosniff');
      const csp = String(res.headers['content-security-policy'] ?? '');
      expect(getCspDirective(csp, 'script-src')).toBe("script-src 'self'");
    });
  });

  describe('when SWAGGER_ENABLED=false', () => {
    let app: NestExpressApplication;

    beforeAll(async () => {
      app = await createConfiguredApp('false');
    });

    afterAll(async () => {
      if (app) {
        await app.close();
      }
    });

    it('disables /docs and /docs-json while API routes keep functioning normally', async () => {
      const server = app.getHttpServer() as App;

      const docsRes = await request(server).get('/docs').expect(404);
      const docsCsp = String(docsRes.headers['content-security-policy'] ?? '');
      expect(getCspDirective(docsCsp, 'script-src')).toBe("script-src 'self'");

      await request(server).get('/docs-json').expect(404);
      await request(server).get('/health').expect(200);
    });
  });
});
