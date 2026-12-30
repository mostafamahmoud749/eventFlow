import { describe, expect, it } from 'vitest';
import { loginSchema } from '../auth/dto/login.dto.js';
import { refreshSchema } from '../auth/dto/refresh.dto.js';
import { registerSchema } from '../auth/dto/register.dto.js';
import { bookingQuerySchema } from '../bookings/dto/booking-query.dto.js';
import { createPaymentIntentSchema } from '../bookings/dto/create-payment-intent.dto.js';
import { organizerBookingQuerySchema } from '../bookings/dto/organizer-booking-query.dto.js';
import { createCategorySchema } from '../categories/dto/create-category.dto.js';
import { idempotencyKeySchema } from '../common/dto/idempotency-key.dto.js';
import { normalizedUuidSchema } from '../common/dto/uuid.dto.js';
import { createEventSchema } from '../events/dto/create-event.dto.js';
import { eventQuerySchema } from '../events/dto/event-query.dto.js';
import { idOrSlugSchema } from '../events/dto/id-or-slug.dto.js';
import { organizerEventQuerySchema } from '../events/dto/organizer-event-query.dto.js';
import { updateEventSchema } from '../events/dto/update-event.dto.js';
import { createHoldSchema } from '../holds/dto/create-hold.dto.js';
import { holdQuerySchema } from '../holds/dto/hold-query.dto.js';
import { createVenueSchema } from '../venues/dto/create-venue.dto.js';
import { updateVenueSchema } from '../venues/dto/update-venue.dto.js';
import { venueQuerySchema } from '../venues/dto/venue-query.dto.js';
import {
  zodObjectToQueryParameters,
  zodSchemaToHeaderParameter,
  zodSchemaToPathParameter,
  zodToOpenApiSchema,
} from './zod-to-openapi.js';

function collectKeys(value: unknown, keys = new Set<string>()): Set<string> {
  if (Array.isArray(value)) {
    for (const item of value) {
      collectKeys(item, keys);
    }
    return keys;
  }
  if (value !== null && typeof value === 'object') {
    for (const [key, entry] of Object.entries(value)) {
      keys.add(key);
      collectKeys(entry, keys);
    }
  }
  return keys;
}

describe('zodToOpenApiSchema', () => {
  const allDtos = [
    ['registerSchema', registerSchema],
    ['loginSchema', loginSchema],
    ['refreshSchema', refreshSchema],
    ['createCategorySchema', createCategorySchema],
    ['createVenueSchema', createVenueSchema],
    ['updateVenueSchema', updateVenueSchema],
    ['venueQuerySchema', venueQuerySchema],
    ['createEventSchema', createEventSchema],
    ['updateEventSchema', updateEventSchema],
    ['eventQuerySchema', eventQuerySchema],
    ['organizerEventQuerySchema', organizerEventQuerySchema],
    ['idOrSlugSchema', idOrSlugSchema],
    ['createHoldSchema', createHoldSchema],
    ['holdQuerySchema', holdQuerySchema],
    ['bookingQuerySchema', bookingQuerySchema],
    ['organizerBookingQuerySchema', organizerBookingQuerySchema],
    ['createPaymentIntentSchema', createPaymentIntentSchema],
    ['idempotencyKeySchema', idempotencyKeySchema],
    ['normalizedUuidSchema', normalizedUuidSchema('Invalid ID')],
  ] as const;

  it.each(allDtos)(
    'converts %s cleanly without throwing or leaking $schema',
    (_name, schema) => {
      const converted = zodToOpenApiSchema(schema);
      expect(converted).toBeDefined();
      expect(typeof converted).toBe('object');

      const keys = collectKeys(converted);
      expect(keys.has('$schema')).toBe(false);
      expect(keys.has('_prefault')).toBe(false);
    },
  );

  it('preserves email format and constraints across string validation pipes', () => {
    const registerJson = zodToOpenApiSchema(registerSchema);
    const emailProp = registerJson.properties?.email;
    expect(emailProp).toMatchObject({
      type: 'string',
      format: 'email',
    });

    const paymentIntentJson = zodToOpenApiSchema(createPaymentIntentSchema);
    const attendeeEmailProp = paymentIntentJson.properties?.attendeeEmail;
    expect(attendeeEmailProp).toMatchObject({
      type: 'string',
      format: 'email',
    });
    expect(paymentIntentJson.required).toBeUndefined();
  });

  it('preserves constraints on idempotencyKeySchema and idOrSlugSchema pipes', () => {
    const idempotencyJson = zodToOpenApiSchema(idempotencyKeySchema);
    expect(idempotencyJson).toMatchObject({
      type: 'string',
      minLength: 1,
      maxLength: 255,
      pattern: '^[A-Za-z0-9._:-]+$',
    });

    const idOrSlugJson = zodToOpenApiSchema(idOrSlugSchema);
    expect(Array.isArray(idOrSlugJson.anyOf)).toBe(true);
    expect(idOrSlugJson.anyOf).toHaveLength(2);
    expect(idOrSlugJson.anyOf?.[0]).toMatchObject({
      type: 'string',
      format: 'uuid',
    });
    expect(idOrSlugJson.anyOf?.[1]).toMatchObject({
      type: 'string',
      minLength: 1,
      maxLength: 150,
    });
  });

  it('converts ISO datetime transform fields as date-time strings and nullable fields as OpenAPI 3.1 anyOf', () => {
    const createEventJson = zodToOpenApiSchema(createEventSchema);
    expect(createEventJson.properties?.startsAt).toMatchObject({
      type: 'string',
      format: 'date-time',
    });
    expect(createEventJson.required).toEqual(
      expect.arrayContaining([
        'title',
        'startsAt',
        'rows',
        'columns',
        'price',
        'vipPrice',
      ]),
    );
    expect(createEventJson.required).not.toContain('accessible');
    expect(createEventJson.required).not.toContain('description');

    const updateEventJson = zodToOpenApiSchema(updateEventSchema);
    expect(updateEventJson.required).toBeUndefined();
    expect(updateEventJson.properties?.description).toMatchObject({
      anyOf: [
        expect.objectContaining({
          type: 'string',
          minLength: 20,
          maxLength: 5000,
        }),
        { type: 'null' },
      ],
    });
  });

  it('converts normalizedUuidSchema transform to UUID string schema', () => {
    const uuidParam = zodSchemaToPathParameter(
      'id',
      normalizedUuidSchema('Invalid booking ID'),
      'Booking UUID',
    );
    expect(uuidParam).toMatchObject({
      name: 'id',
      in: 'path',
      required: true,
      description: 'Booking UUID',
      schema: {
        type: 'string',
        format: 'uuid',
      },
    });
  });

  it('expands query DTO schemas with preprocess/defaults into OpenAPI query parameters', () => {
    const eventParams = zodObjectToQueryParameters(eventQuerySchema, {
      search: 'Search text',
    });
    const byName = new Map(eventParams.map((p) => [p.name, p]));

    expect(byName.get('search')).toMatchObject({
      in: 'query',
      required: false,
      description: 'Search text',
      schema: { type: 'string', maxLength: 100 },
    });
    expect(byName.get('accessible')?.schema).toMatchObject({
      type: 'string',
      enum: ['true', 'false'],
    });
    expect(byName.get('sort')?.schema).toMatchObject({
      type: 'string',
      enum: ['recommended', 'date', 'price-low', 'price-high'],
      default: 'recommended',
    });
    expect(byName.get('page')).toMatchObject({
      required: false,
      schema: { type: 'integer', minimum: 1, maximum: 1000, default: 1 },
    });
    expect(byName.get('limit')).toMatchObject({
      required: false,
      schema: { type: 'integer', minimum: 1, maximum: 50, default: 20 },
    });
    expect(byName.get('from')?.schema).toMatchObject({
      type: 'string',
      format: 'date-time',
    });
  });

  it('builds header parameters cleanly from idempotencyKeySchema', () => {
    const header = zodSchemaToHeaderParameter(
      'Idempotency-Key',
      idempotencyKeySchema,
      'Client-generated idempotency key',
      { example: 'hold-550e8400-e29b-41d4-a716-446655440000' },
    );

    expect(header).toMatchObject({
      name: 'Idempotency-Key',
      in: 'header',
      required: true,
      example: 'hold-550e8400-e29b-41d4-a716-446655440000',
      schema: {
        type: 'string',
        minLength: 1,
        maxLength: 255,
      },
    });
  });
});
