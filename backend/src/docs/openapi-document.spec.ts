import { describe, expect, it } from 'vitest';
import { buildOpenApiDocument } from './openapi-document.js';
import type {
  HttpMethod,
  OpenApiDocument,
  OpenApiOperation,
  OpenApiParameter,
  OpenApiReference,
} from './openapi.types.js';

const HTTP_METHODS: HttpMethod[] = ['get', 'post', 'put', 'patch', 'delete'];

function collectEntries(
  value: unknown,
  path: string[] = [],
  out: Array<{ path: string; key: string; value: unknown }> = [],
): Array<{ path: string; key: string; value: unknown }> {
  if (Array.isArray(value)) {
    value.forEach((item, index) => {
      collectEntries(item, [...path, String(index)], out);
    });
    return out;
  }

  if (value !== null && typeof value === 'object') {
    for (const [key, entry] of Object.entries(value)) {
      out.push({ path: [...path, key].join('.'), key, value: entry });
      collectEntries(entry, [...path, key], out);
    }
  }

  return out;
}

function resolveRef(doc: OpenApiDocument, ref: string): unknown {
  if (!ref.startsWith('#/')) return undefined;
  const segments = ref.slice(2).split('/');
  let current: unknown = doc;
  for (const segment of segments) {
    if (current === null || typeof current !== 'object') return undefined;
    current = (current as Record<string, unknown>)[segment];
  }
  return current;
}

function getAllOperations(
  doc: OpenApiDocument,
): Array<{ method: HttpMethod; path: string; operation: OpenApiOperation }> {
  const ops: Array<{
    method: HttpMethod;
    path: string;
    operation: OpenApiOperation;
  }> = [];

  for (const [path, pathItem] of Object.entries(doc.paths)) {
    for (const method of HTTP_METHODS) {
      const operation = pathItem[method];
      if (operation) {
        ops.push({ method, path, operation });
      }
    }
  }

  return ops;
}

function resolveParameters(
  doc: OpenApiDocument,
  params: Array<OpenApiParameter | OpenApiReference> = [],
): OpenApiParameter[] {
  return params.map((param) => {
    if ('$ref' in param) {
      const resolved = resolveRef(doc, param.$ref);
      if (!resolved || typeof resolved !== 'object') {
        throw new Error(`Unresolved parameter ref: ${param.$ref}`);
      }
      return resolved as OpenApiParameter;
    }
    return param;
  });
}

describe('buildOpenApiDocument', () => {
  const doc = buildOpenApiDocument();
  const operations = getAllOperations(doc);

  it('produces a valid OpenAPI 3.1.0 document skeleton', () => {
    expect(doc.openapi).toBe('3.1.0');
    expect(doc.jsonSchemaDialect).toBe(
      'https://json-schema.org/draft/2020-12/schema',
    );
    expect(doc.info.title).toBe('EventFlow API');
    expect(doc.info.version).toBe('1.0.0');
    expect(doc.servers?.[0]?.url).toBe('/');
    expect(
      buildOpenApiDocument({ serverUrl: 'https://api.eventflow.dev' })
        .servers?.[0]?.url,
    ).toBe('https://api.eventflow.dev');
    expect(doc.tags?.map((tag) => tag.name)).toEqual([
      'Health',
      'Auth',
      'Categories',
      'Venues',
      'Events',
      'Seats',
      'Holds',
      'Bookings',
      'Webhooks',
    ]);
  });

  it('covers every controller route across all backend modules (33 operations)', () => {
    const expectedRoutes = [
      'GET /health',
      'POST /auth/register',
      'POST /auth/login',
      'POST /auth/refresh',
      'POST /auth/logout',
      'GET /auth/me',
      'GET /categories',
      'POST /categories',
      'DELETE /categories/{id}',
      'GET /venues',
      'GET /venues/{id}',
      'POST /venues',
      'PATCH /venues/{id}',
      'DELETE /venues/{id}',
      'GET /events',
      'POST /events',
      'GET /events/manage',
      'GET /events/manage/{id}',
      'GET /events/{idOrSlug}',
      'PATCH /events/{id}',
      'DELETE /events/{id}',
      'PATCH /events/{id}/publish',
      'PATCH /events/{id}/cancel',
      'GET /events/{eventId}/seats',
      'GET /holds',
      'POST /holds',
      'GET /holds/{id}',
      'DELETE /holds/{id}',
      'GET /bookings',
      'GET /bookings/manage',
      'GET /bookings/{id}',
      'POST /bookings/{id}/payment-intent',
      'POST /webhooks/stripe',
    ].sort();

    const actualRoutes = operations
      .map(({ method, path }) => `${method.toUpperCase()} ${path}`)
      .sort();

    expect(actualRoutes).toEqual(expectedRoutes);

    const operationIds = operations.map(
      ({ operation }) => operation.operationId,
    );
    expect(new Set(operationIds).size).toBe(operationIds.length);
  });

  it('has zero $schema leaks and zero dangling $ref pointers', () => {
    const entries = collectEntries(doc);

    const schemaLeaks = entries.filter(({ key }) => key === '$schema');
    expect(schemaLeaks).toEqual([]);

    const refs = entries.filter(({ key }) => key === '$ref');
    expect(refs.length).toBeGreaterThan(0);

    for (const entry of refs) {
      expect(typeof entry.value).toBe('string');
      expect(
        resolveRef(doc, entry.value as string),
        `Broken $ref at ${entry.path}: ${String(entry.value)}`,
      ).toBeDefined();
    }
  });

  it('defines bearerAuth security scheme and accurate per-operation security & role notes', () => {
    expect(doc.components.securitySchemes?.bearerAuth).toMatchObject({
      type: 'http',
      scheme: 'bearer',
      bearerFormat: 'JWT',
    });

    const publicRoutes = new Set([
      'GET /health',
      'POST /auth/register',
      'POST /auth/login',
      'POST /auth/refresh',
      'POST /auth/logout',
      'GET /categories',
      'GET /venues',
      'GET /venues/{id}',
      'GET /events',
      'GET /events/{idOrSlug}',
      'GET /events/{eventId}/seats',
      'POST /webhooks/stripe',
    ]);

    for (const { method, path, operation } of operations) {
      const route = `${method.toUpperCase()} ${path}`;
      if (publicRoutes.has(route)) {
        expect(operation.security, `${route} should be public`).toBeUndefined();
      } else {
        expect(
          operation.security,
          `${route} should require bearerAuth`,
        ).toEqual([{ bearerAuth: [] }]);
      }
    }

    expect(doc.paths['/categories']?.post?.description).toContain('ADMIN');
    expect(doc.paths['/venues']?.post?.description).toContain('ADMIN');
    expect(doc.paths['/events']?.post?.description).toContain('ORGANIZER');
    expect(doc.paths['/bookings/manage']?.get?.description).toContain(
      'ORGANIZER',
    );
    expect(doc.paths['/holds']?.post?.description).toContain('ATTENDEE');
  });

  it('documents required Idempotency-Key and stripe-signature headers', () => {
    const createHoldParams = resolveParameters(
      doc,
      doc.paths['/holds']?.post?.parameters,
    );
    const holdIdempotency = createHoldParams.find(
      (p) => p.in === 'header' && p.name === 'Idempotency-Key',
    );
    expect(holdIdempotency).toMatchObject({
      required: true,
      schema: {
        type: 'string',
        minLength: 1,
        maxLength: 255,
      },
    });

    const paymentIntentParams = resolveParameters(
      doc,
      doc.paths['/bookings/{id}/payment-intent']?.post?.parameters,
    );
    const piIdempotency = paymentIntentParams.find(
      (p) => p.in === 'header' && p.name === 'Idempotency-Key',
    );
    expect(piIdempotency?.required).toBe(true);

    const webhookParams = resolveParameters(
      doc,
      doc.paths['/webhooks/stripe']?.post?.parameters,
    );
    const stripeSig = webhookParams.find(
      (p) => p.in === 'header' && p.name === 'stripe-signature',
    );
    expect(stripeSig?.required).toBe(true);
  });

  it('documents rate-limit headers, per-route limits, and realistic error statuses', () => {
    expect(Object.keys(doc.components.headers ?? {})).toEqual(
      expect.arrayContaining([
        'X-RateLimit-Limit',
        'X-RateLimit-Remaining',
        'X-RateLimit-Reset',
        'Retry-After',
      ]),
    );

    const tooManyRequests = doc.components.responses?.TooManyRequests;
    expect(tooManyRequests?.headers).toHaveProperty('Retry-After');
    expect(tooManyRequests?.headers).toHaveProperty('X-RateLimit-Limit');

    const throttleExempt = new Set(['GET /health', 'POST /webhooks/stripe']);
    for (const { method, path, operation } of operations) {
      const route = `${method.toUpperCase()} ${path}`;
      if (throttleExempt.has(route)) {
        expect(
          operation.responses['429'],
          `${route} is @SkipThrottle`,
        ).toBeUndefined();
      } else {
        expect(
          operation.responses['429'],
          `${route} should document 429`,
        ).toBeDefined();
      }
    }

    expect(doc.paths['/auth/register']?.post?.description).toContain(
      '5 requests / 60s',
    );
    expect(doc.paths['/auth/login']?.post?.description).toContain(
      '10 requests / 60s',
    );
    expect(doc.paths['/auth/refresh']?.post?.description).toContain(
      '20 requests / 60s',
    );
    expect(doc.paths['/holds']?.post?.description).toContain(
      '30 requests / 60s',
    );
    expect(
      doc.paths['/bookings/{id}/payment-intent']?.post?.description,
    ).toContain('15 requests / 60s');

    const documentedStatuses = new Set(
      operations.flatMap(({ operation }) => Object.keys(operation.responses)),
    );
    for (const status of [
      '200',
      '201',
      '204',
      '400',
      '401',
      '403',
      '404',
      '409',
      '422',
      '429',
      '502',
      '503',
    ]) {
      expect(documentedStatuses.has(status)).toBe(true);
    }
  });

  it('embeds Zod-derived request DTO schemas with expected constraints', () => {
    const schemas = doc.components.schemas ?? {};

    expect(schemas.RegisterRequest?.properties?.email).toMatchObject({
      type: 'string',
      format: 'email',
    });
    expect(schemas.CreateHoldRequest).toMatchObject({
      type: 'object',
      required: ['eventId', 'seatIds'],
      properties: {
        eventId: { type: 'string', format: 'uuid' },
        seatIds: {
          type: 'array',
          minItems: 1,
          maxItems: 10,
          uniqueItems: true,
        },
      },
    });
    expect(schemas.CreateEventRequest?.properties?.startsAt).toMatchObject({
      type: 'string',
      format: 'date-time',
    });
  });
});
