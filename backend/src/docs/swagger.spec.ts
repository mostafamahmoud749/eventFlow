import type { ConfigService } from '@nestjs/config';
import type { NestExpressApplication } from '@nestjs/platform-express';
import express from 'express';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import type { Env } from '../config/env.schema.js';
import {
  createHelmetMiddleware,
  DOCS_JSON_PATH,
  DOCS_PATH,
  setupSwagger,
} from './swagger.js';

function createMockConfig(
  overrides: Partial<Env> = {},
): ConfigService<Env, true> {
  const values: Partial<Env> = {
    PORT: 3001,
    SWAGGER_ENABLED: true,
    ...overrides,
  };

  return {
    get: <K extends keyof Env>(key: K) => values[key],
  } as unknown as ConfigService<Env, true>;
}

function createMockNestApp(
  expressApp: express.Express,
): NestExpressApplication {
  return {
    getHttpAdapter: () => ({
      getInstance: () => expressApp,
    }),
  } as unknown as NestExpressApplication;
}

function getDirective(cspHeader: string, directive: string): string {
  return (
    cspHeader
      .split(';')
      .map((part) => part.trim())
      .find((part) => part.startsWith(`${directive} `)) ?? ''
  );
}

describe('Swagger setup & Helmet CSP middleware', () => {
  it('mounts /docs and /docs-json when SWAGGER_ENABLED is true and keeps strict CSP on API routes', async () => {
    const expressApp = express();
    const config = createMockConfig({ SWAGGER_ENABLED: true, PORT: 3001 });

    expressApp.use(createHelmetMiddleware({ swaggerEnabled: true }));
    const result = setupSwagger(createMockNestApp(expressApp), config);
    expressApp.get('/api/ping', (_req, res) => {
      res.json({ ok: true });
    });

    expect(result.enabled).toBe(true);
    expect(result.docsPath).toBe(DOCS_PATH);
    expect(result.jsonPath).toBe(DOCS_JSON_PATH);
    expect(result.document?.openapi).toBe('3.1.0');

    const docsRes = await request(expressApp).get('/docs').expect(200);
    expect(docsRes.headers['content-type']).toMatch(/text\/html/);
    expect(docsRes.text).toContain('<div id="swagger-ui"></div>');
    expect(docsRes.text).toContain('EventFlow API Docs');
    expect(docsRes.text).toContain('/docs/swagger-ui-bundle.js');
    expect(docsRes.text).toContain('/docs/swagger-ui-init.js');
    expect(docsRes.headers['x-content-type-options']).toBe('nosniff');

    const docsCsp = String(docsRes.headers['content-security-policy'] ?? '');
    expect(getDirective(docsCsp, 'script-src')).toContain("'unsafe-inline'");
    expect(getDirective(docsCsp, 'style-src')).toContain("'unsafe-inline'");
    expect(docsCsp).not.toContain('upgrade-insecure-requests');

    const initJsRes = await request(expressApp)
      .get('/docs/swagger-ui-init.js')
      .expect(200);
    expect(initJsRes.headers['content-type']).toMatch(/javascript/);
    expect(initJsRes.text).toContain('SwaggerUIBundle');

    const jsonRes = await request(expressApp).get('/docs-json').expect(200);
    expect(jsonRes.headers['content-type']).toMatch(/application\/json/);
    expect(jsonRes.body).toMatchObject({
      openapi: '3.1.0',
      info: { title: 'EventFlow API' },
    });

    const jsonCsp = String(jsonRes.headers['content-security-policy'] ?? '');
    expect(getDirective(jsonCsp, 'script-src')).toBe("script-src 'self'");

    const apiRes = await request(expressApp).get('/api/ping').expect(200);
    expect(apiRes.headers['x-content-type-options']).toBe('nosniff');
    const apiCsp = String(apiRes.headers['content-security-policy'] ?? '');
    expect(getDirective(apiCsp, 'script-src')).toBe("script-src 'self'");
  });

  it('does not mount /docs or /docs-json when SWAGGER_ENABLED is false', async () => {
    const expressApp = express();
    const config = createMockConfig({ SWAGGER_ENABLED: false, PORT: 3001 });

    expressApp.use(createHelmetMiddleware({ swaggerEnabled: false }));
    const result = setupSwagger(createMockNestApp(expressApp), config);
    expressApp.get('/api/ping', (_req, res) => {
      res.json({ ok: true });
    });
    expressApp.use((_req, res) => {
      res.status(404).json({ statusCode: 404, message: 'Not Found' });
    });

    expect(result).toEqual({
      enabled: false,
      docsPath: DOCS_PATH,
      jsonPath: DOCS_JSON_PATH,
    });

    const docsRes = await request(expressApp).get('/docs').expect(404);
    const docsCsp = String(docsRes.headers['content-security-policy'] ?? '');
    expect(getDirective(docsCsp, 'script-src')).toBe("script-src 'self'");

    await request(expressApp).get('/docs-json').expect(404);

    const apiRes = await request(expressApp).get('/api/ping').expect(200);
    const apiCsp = String(apiRes.headers['content-security-policy'] ?? '');
    expect(getDirective(apiCsp, 'script-src')).toBe("script-src 'self'");
  });

  it('respects explicit options.enabled override regardless of ConfigService value', async () => {
    const expressApp = express();
    const config = createMockConfig({ SWAGGER_ENABLED: true, PORT: 3001 });

    const result = setupSwagger(createMockNestApp(expressApp), config, {
      enabled: false,
    });

    expect(result.enabled).toBe(false);
    await request(expressApp).get('/docs').expect(404);
    await request(expressApp).get('/docs-json').expect(404);
  });
});
