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
import type {
  OpenApiDocument,
  OpenApiHeader,
  OpenApiParameter,
  OpenApiReference,
  OpenApiRequestBody,
  OpenApiResponse,
  OpenApiSchemaObject,
  OpenApiSchemaOrRef,
  OpenApiSecurityRequirement,
} from './openapi.types.js';
import {
  zodObjectToQueryParameters,
  zodSchemaToHeaderParameter,
  zodSchemaToPathParameter,
  zodToOpenApiSchema,
} from './zod-to-openapi.js';

export interface BuildOpenApiDocumentOptions {
  port?: number;
  serverUrl?: string;
  version?: string;
}

const BEARER_AUTH: OpenApiSecurityRequirement[] = [{ bearerAuth: [] }];

const RATE_LIMIT_HEADERS: Record<string, OpenApiReference> = {
  'X-RateLimit-Limit': { $ref: '#/components/headers/X-RateLimit-Limit' },
  'X-RateLimit-Remaining': {
    $ref: '#/components/headers/X-RateLimit-Remaining',
  },
  'X-RateLimit-Reset': { $ref: '#/components/headers/X-RateLimit-Reset' },
};

const RATE_LIMITED_429_HEADERS: Record<string, OpenApiReference> = {
  ...RATE_LIMIT_HEADERS,
  'Retry-After': { $ref: '#/components/headers/Retry-After' },
};

function ref(path: string): OpenApiReference {
  return { $ref: path };
}

function schemaRef(name: string): OpenApiReference {
  return ref(`#/components/schemas/${name}`);
}

function responseRef(name: string): OpenApiReference {
  return ref(`#/components/responses/${name}`);
}

function paramRef(name: string): OpenApiReference {
  return ref(`#/components/parameters/${name}`);
}

function nullable(schema: OpenApiSchemaOrRef): OpenApiSchemaObject {
  return { anyOf: [schema, { type: 'null' }] };
}

function jsonContent(
  schema: OpenApiSchemaOrRef,
  example?: unknown,
): Record<string, { schema: OpenApiSchemaOrRef; example?: unknown }> {
  return {
    'application/json':
      example !== undefined ? { schema, example } : { schema },
  };
}

function jsonResponse(
  description: string,
  schema: OpenApiSchemaOrRef,
  options: { throttled?: boolean; example?: unknown } = {},
): OpenApiResponse {
  const response: OpenApiResponse = {
    description,
    content: jsonContent(schema, options.example),
  };

  if (options.throttled !== false) {
    response.headers = RATE_LIMIT_HEADERS;
  }

  return response;
}

function noContentResponse(
  description: string,
  throttled = true,
): OpenApiResponse {
  const response: OpenApiResponse = { description };
  if (throttled) {
    response.headers = RATE_LIMIT_HEADERS;
  }
  return response;
}

function errorResponse(
  description: string,
  statusCode: number,
  message: string,
  error: string,
  options: {
    headers?: Record<string, OpenApiHeader | OpenApiReference>;
    schemaName?: string;
    example?: unknown;
  } = {},
): OpenApiResponse {
  const response: OpenApiResponse = {
    description,
    content: jsonContent(
      schemaRef(options.schemaName ?? 'ErrorResponse'),
      options.example ?? {
        statusCode,
        message,
        error,
      },
    ),
  };

  if (options.headers) {
    response.headers = options.headers;
  }

  return response;
}

function jsonBody(
  schemaName: string,
  description: string,
  required = true,
): OpenApiRequestBody {
  return {
    description,
    required,
    content: jsonContent(schemaRef(schemaName)),
  };
}

function uuidPathParam(
  name: string,
  description: string,
  errorMessage: string,
): OpenApiParameter {
  return zodSchemaToPathParameter(
    name,
    normalizedUuidSchema(errorMessage),
    description,
    '550e8400-e29b-41d4-a716-446655440000',
  );
}

const idOrSlugPathParam = (
  name: string,
  description: string,
): OpenApiParameter =>
  zodSchemaToPathParameter(
    name,
    idOrSlugSchema,
    description,
    'cairo-jazz-night-a1b2c3d4e5f6',
  );

function buildSchemas(): Record<string, OpenApiSchemaObject> {
  const createHoldOpenApi = zodToOpenApiSchema(createHoldSchema);
  if (
    createHoldOpenApi.properties?.seatIds &&
    !('$ref' in createHoldOpenApi.properties.seatIds)
  ) {
    createHoldOpenApi.properties.seatIds.uniqueItems = true;
  }

  return {
    // -------------------------------------------------------------------------
    // Request DTOs — generated directly from Zod v4 schemas (single source of truth)
    // -------------------------------------------------------------------------
    RegisterRequest: zodToOpenApiSchema(registerSchema),
    LoginRequest: zodToOpenApiSchema(loginSchema),
    RefreshRequest: zodToOpenApiSchema(refreshSchema),
    CreateCategoryRequest: zodToOpenApiSchema(createCategorySchema),
    CreateVenueRequest: zodToOpenApiSchema(createVenueSchema),
    UpdateVenueRequest: zodToOpenApiSchema(updateVenueSchema),
    CreateEventRequest: zodToOpenApiSchema(createEventSchema),
    UpdateEventRequest: zodToOpenApiSchema(updateEventSchema),
    CreateHoldRequest: createHoldOpenApi,
    CreatePaymentIntentRequest: zodToOpenApiSchema(createPaymentIntentSchema),

    // -------------------------------------------------------------------------
    // Health
    // -------------------------------------------------------------------------
    DependencyHealthStatus: {
      type: 'string',
      enum: ['up', 'down'],
    },
    HealthCheckResponse: {
      type: 'object',
      required: ['status', 'timestamp', 'checks'],
      properties: {
        status: { type: 'string', enum: ['ok', 'degraded'] },
        timestamp: { type: 'string', format: 'date-time' },
        checks: {
          type: 'object',
          required: ['postgres', 'redis'],
          properties: {
            postgres: schemaRef('DependencyHealthStatus'),
            redis: schemaRef('DependencyHealthStatus'),
          },
        },
      },
    },

    // -------------------------------------------------------------------------
    // Auth & Users
    // -------------------------------------------------------------------------
    Role: {
      type: 'string',
      enum: ['ATTENDEE', 'ORGANIZER', 'ADMIN'],
    },
    AuthUser: {
      type: 'object',
      required: [
        'id',
        'email',
        'name',
        'role',
        'avatarUrl',
        'city',
        'notificationsEnabled',
        'createdAt',
      ],
      properties: {
        id: { type: 'string', format: 'uuid' },
        email: { type: 'string', format: 'email' },
        name: { type: 'string' },
        role: schemaRef('Role'),
        avatarUrl: nullable({ type: 'string' }),
        city: nullable({ type: 'string' }),
        notificationsEnabled: { type: 'boolean' },
        createdAt: { type: 'string', format: 'date-time' },
      },
    },
    AuthTokens: {
      type: 'object',
      required: ['accessToken', 'refreshToken'],
      properties: {
        accessToken: {
          type: 'string',
          description: 'Signed JWT access token for Authorization: Bearer.',
        },
        refreshToken: {
          type: 'string',
          format: 'uuid',
          description:
            'Single-use opaque refresh token stored as a SHA-256 hash and rotated on each refresh.',
        },
      },
    },
    AuthResponse: {
      type: 'object',
      required: ['accessToken', 'refreshToken', 'user'],
      properties: {
        accessToken: { type: 'string' },
        refreshToken: { type: 'string', format: 'uuid' },
        user: schemaRef('AuthUser'),
      },
    },

    // -------------------------------------------------------------------------
    // Catalog: Categories, Venues, Events & Seats
    // -------------------------------------------------------------------------
    Category: {
      type: 'object',
      required: ['id', 'name', 'slug'],
      properties: {
        id: { type: 'string', format: 'uuid' },
        name: { type: 'string' },
        slug: { type: 'string' },
      },
    },
    Venue: {
      type: 'object',
      required: [
        'id',
        'name',
        'capacity',
        'street',
        'area',
        'city',
        'country',
        'createdAt',
        'updatedAt',
      ],
      properties: {
        id: { type: 'string', format: 'uuid' },
        name: { type: 'string' },
        capacity: nullable({ type: 'integer', minimum: 1 }),
        street: nullable({ type: 'string' }),
        area: nullable({ type: 'string' }),
        city: { type: 'string' },
        country: { type: 'string' },
        createdAt: { type: 'string', format: 'date-time' },
        updatedAt: { type: 'string', format: 'date-time' },
      },
    },
    EventVenue: {
      type: 'object',
      required: ['id', 'name', 'area', 'city'],
      properties: {
        id: { type: 'string', format: 'uuid' },
        name: { type: 'string' },
        area: nullable({ type: 'string' }),
        city: { type: 'string' },
      },
    },
    EventOrganizer: {
      type: 'object',
      required: ['id', 'name'],
      properties: {
        id: { type: 'string', format: 'uuid' },
        name: { type: 'string' },
      },
    },
    TicketClass: {
      type: 'object',
      required: ['id', 'name', 'price'],
      properties: {
        id: { type: 'string', format: 'uuid' },
        name: { type: 'string', example: 'Standard' },
        price: { type: 'number', example: 250 },
      },
    },
    SeatSummary: {
      type: 'object',
      required: ['total', 'available', 'held', 'booked'],
      properties: {
        total: { type: 'integer', minimum: 0 },
        available: { type: 'integer', minimum: 0 },
        held: { type: 'integer', minimum: 0 },
        booked: { type: 'integer', minimum: 0 },
      },
    },
    EventStatus: {
      type: 'string',
      enum: ['DRAFT', 'PUBLISHED', 'CANCELLED'],
    },
    Event: {
      type: 'object',
      required: [
        'id',
        'title',
        'slug',
        'description',
        'coverImageUrl',
        'doorsAt',
        'startsAt',
        'endsAt',
        'rows',
        'columns',
        'minPrice',
        'accessible',
        'status',
        'organizerId',
        'categoryId',
        'venueId',
        'createdAt',
        'updatedAt',
        'category',
        'venue',
        'organizer',
        'ticketClasses',
      ],
      properties: {
        id: { type: 'string', format: 'uuid' },
        title: { type: 'string' },
        slug: { type: 'string' },
        description: nullable({ type: 'string' }),
        coverImageUrl: nullable({ type: 'string' }),
        doorsAt: nullable({ type: 'string', format: 'date-time' }),
        startsAt: { type: 'string', format: 'date-time' },
        endsAt: nullable({ type: 'string', format: 'date-time' }),
        rows: { type: 'integer', minimum: 3, maximum: 26 },
        columns: { type: 'integer', minimum: 2, maximum: 20 },
        minPrice: { type: 'number' },
        accessible: { type: 'boolean' },
        status: schemaRef('EventStatus'),
        organizerId: { type: 'string', format: 'uuid' },
        categoryId: nullable({ type: 'string', format: 'uuid' }),
        venueId: nullable({ type: 'string', format: 'uuid' }),
        createdAt: { type: 'string', format: 'date-time' },
        updatedAt: { type: 'string', format: 'date-time' },
        category: nullable(schemaRef('Category')),
        venue: nullable(schemaRef('EventVenue')),
        organizer: schemaRef('EventOrganizer'),
        ticketClasses: {
          type: 'array',
          items: schemaRef('TicketClass'),
        },
      },
    },
    OrganizerEventDetail: {
      allOf: [
        schemaRef('Event'),
        {
          type: 'object',
          required: ['seatSummary'],
          properties: {
            seatSummary: schemaRef('SeatSummary'),
          },
        },
      ],
    },
    SeatStatus: {
      type: 'string',
      enum: ['AVAILABLE', 'HELD', 'BOOKED'],
    },
    Seat: {
      type: 'object',
      required: [
        'id',
        'row',
        'number',
        'label',
        'ticketClassId',
        'tier',
        'price',
        'status',
      ],
      properties: {
        id: { type: 'string', format: 'uuid' },
        row: { type: 'string', example: 'A' },
        number: { type: 'integer', minimum: 1, example: 1 },
        label: { type: 'string', example: 'A1' },
        ticketClassId: { type: 'string', format: 'uuid' },
        tier: { type: 'string', example: 'VIP' },
        price: { type: 'number', example: 500 },
        status: schemaRef('SeatStatus'),
      },
    },
    EventSeatsResponse: {
      type: 'object',
      required: [
        'eventId',
        'rows',
        'columns',
        'seatSummary',
        'ticketClasses',
        'seats',
      ],
      properties: {
        eventId: { type: 'string', format: 'uuid' },
        rows: { type: 'integer', minimum: 3, maximum: 26 },
        columns: { type: 'integer', minimum: 2, maximum: 20 },
        seatSummary: schemaRef('SeatSummary'),
        ticketClasses: {
          type: 'array',
          items: schemaRef('TicketClass'),
        },
        seats: {
          type: 'array',
          items: schemaRef('Seat'),
        },
      },
    },

    // -------------------------------------------------------------------------
    // Holds, Bookings, Payments & Tickets
    // -------------------------------------------------------------------------
    BookingStatus: {
      type: 'string',
      enum: ['PENDING', 'CONFIRMED', 'CANCELLED', 'EXPIRED'],
    },
    SeatHold: {
      type: 'object',
      required: [
        'id',
        'eventId',
        'status',
        'expiresAt',
        'subtotal',
        'serviceFee',
        'totalPrice',
        'currency',
        'attendeeName',
        'attendeeEmail',
        'seats',
      ],
      properties: {
        id: { type: 'string', format: 'uuid' },
        eventId: { type: 'string', format: 'uuid' },
        status: schemaRef('BookingStatus'),
        expiresAt: { type: 'string', format: 'date-time' },
        subtotal: { type: 'number', example: 500 },
        serviceFee: {
          type: 'number',
          description:
            '5% platform service fee calculated in integer piasters.',
          example: 25,
        },
        totalPrice: { type: 'number', example: 525 },
        currency: { type: 'string', example: 'EGP' },
        attendeeName: { type: 'string' },
        attendeeEmail: { type: 'string', format: 'email' },
        seats: {
          type: 'array',
          items: schemaRef('Seat'),
        },
      },
    },
    BookingEventSummary: {
      type: 'object',
      required: [
        'id',
        'title',
        'slug',
        'coverImageUrl',
        'startsAt',
        'endsAt',
        'category',
        'venue',
      ],
      properties: {
        id: { type: 'string', format: 'uuid' },
        title: { type: 'string' },
        slug: { type: 'string' },
        coverImageUrl: nullable({ type: 'string' }),
        startsAt: { type: 'string', format: 'date-time' },
        endsAt: nullable({ type: 'string', format: 'date-time' }),
        category: nullable(schemaRef('Category')),
        venue: nullable(schemaRef('EventVenue')),
      },
    },
    TicketStatus: {
      type: 'string',
      enum: ['VALID', 'USED', 'CANCELLED'],
    },
    BookingTicket: {
      type: 'object',
      required: [
        'id',
        'qrCode',
        'status',
        'checkedInAt',
        'seatId',
        'seatLabel',
        'tier',
        'price',
      ],
      properties: {
        id: { type: 'string', format: 'uuid' },
        qrCode: { type: 'string', example: 'EF-9F8E7D6C5B4A3210' },
        status: schemaRef('TicketStatus'),
        checkedInAt: nullable({ type: 'string', format: 'date-time' }),
        seatId: { type: 'string', format: 'uuid' },
        seatLabel: { type: 'string', example: 'A1' },
        tier: { type: 'string', example: 'VIP' },
        price: { type: 'number', example: 500 },
      },
    },
    PaymentStatus: {
      type: 'string',
      enum: ['PENDING', 'SUCCESS', 'FAILED', 'REFUNDED'],
    },
    BookingPayment: {
      type: 'object',
      required: ['id', 'status', 'provider', 'amount', 'currency', 'createdAt'],
      properties: {
        id: { type: 'string', format: 'uuid' },
        status: schemaRef('PaymentStatus'),
        provider: { type: 'string', example: 'stripe' },
        amount: { type: 'number', example: 525 },
        currency: { type: 'string', example: 'EGP' },
        createdAt: { type: 'string', format: 'date-time' },
      },
    },
    Booking: {
      type: 'object',
      required: [
        'id',
        'eventId',
        'status',
        'subtotal',
        'serviceFee',
        'totalPrice',
        'currency',
        'attendeeName',
        'attendeeEmail',
        'expiresAt',
        'createdAt',
        'event',
        'seats',
        'tickets',
        'payment',
      ],
      properties: {
        id: { type: 'string', format: 'uuid' },
        eventId: { type: 'string', format: 'uuid' },
        status: schemaRef('BookingStatus'),
        subtotal: { type: 'number' },
        serviceFee: { type: 'number' },
        totalPrice: { type: 'number' },
        currency: { type: 'string', example: 'EGP' },
        attendeeName: { type: 'string' },
        attendeeEmail: { type: 'string', format: 'email' },
        expiresAt: { type: 'string', format: 'date-time' },
        createdAt: { type: 'string', format: 'date-time' },
        event: schemaRef('BookingEventSummary'),
        seats: {
          type: 'array',
          items: schemaRef('Seat'),
        },
        tickets: {
          type: 'array',
          items: schemaRef('BookingTicket'),
        },
        payment: nullable(schemaRef('BookingPayment')),
      },
    },
    PaymentIntentResponse: {
      type: 'object',
      required: [
        'paymentId',
        'paymentIntentId',
        'clientSecret',
        'amount',
        'currency',
      ],
      properties: {
        paymentId: { type: 'string', format: 'uuid' },
        paymentIntentId: { type: 'string', example: 'pi_3R1234567890abcdef' },
        clientSecret: {
          type: 'string',
          example: 'pi_3R1234567890abcdef_secret_xyz123',
        },
        amount: { type: 'number', example: 525 },
        currency: { type: 'string', example: 'EGP' },
      },
    },

    // -------------------------------------------------------------------------
    // Stripe Webhooks
    // -------------------------------------------------------------------------
    StripeWebhookEvent: {
      type: 'object',
      description:
        'Raw Stripe webhook event payload signed with HMAC-SHA256. EventFlow processes payment_intent.succeeded and payment_intent.payment_failed and acknowledges other event types cleanly.',
      required: ['id', 'object', 'type', 'data'],
      properties: {
        id: { type: 'string', example: 'evt_3R1234567890abcdef' },
        object: { type: 'string', const: 'event' },
        type: {
          type: 'string',
          example: 'payment_intent.succeeded',
        },
        data: {
          type: 'object',
          required: ['object'],
          properties: {
            object: {
              type: 'object',
              description: 'Stripe PaymentIntent object.',
              additionalProperties: true,
            },
          },
        },
      },
      additionalProperties: true,
    },
    StripeWebhookAckResponse: {
      type: 'object',
      required: ['received'],
      properties: {
        received: { type: 'boolean', const: true },
      },
    },

    // -------------------------------------------------------------------------
    // Errors
    // -------------------------------------------------------------------------
    ValidationIssue: {
      type: 'object',
      required: ['path', 'message'],
      properties: {
        path: { type: 'string', example: 'email' },
        message: {
          type: 'string',
          example: 'Please enter a valid email address',
        },
      },
    },
    ValidationErrorResponse: {
      type: 'object',
      required: ['message'],
      properties: {
        statusCode: { type: 'integer', example: 400 },
        message: { type: 'string', example: 'Validation failed' },
        error: { type: 'string', example: 'Bad Request' },
        errors: {
          type: 'array',
          items: schemaRef('ValidationIssue'),
        },
      },
    },
    ErrorResponse: {
      type: 'object',
      required: ['statusCode', 'message'],
      properties: {
        statusCode: { type: 'integer', example: 409 },
        message: {
          oneOf: [
            { type: 'string' },
            { type: 'array', items: { type: 'string' } },
          ],
          example: 'One or more selected seats are unavailable',
        },
        error: { type: 'string', example: 'Conflict' },
      },
    },
  };
}

function buildComponents(): OpenApiDocument['components'] {
  return {
    securitySchemes: {
      bearerAuth: {
        type: 'http',
        scheme: 'bearer',
        bearerFormat: 'JWT',
        description:
          'JWT access token obtained from `POST /auth/register`, `POST /auth/login`, or `POST /auth/refresh`. Send as `Authorization: Bearer <token>`.',
      },
    },
    parameters: {
      IdempotencyKeyHeader: zodSchemaToHeaderParameter(
        'Idempotency-Key',
        idempotencyKeySchema,
        'Client-generated idempotency key (1–255 chars; `[A-Za-z0-9._:-]+`). Scoped per `(userId, endpoint)` for 24 hours: replays cached 2xx response for identical payloads, returns `409` while an identical request is in-flight, and returns `422` if reused with a different payload.',
        {
          required: true,
          example: 'hold-550e8400-e29b-41d4-a716-446655440000',
        },
      ),
      StripeSignatureHeader: {
        name: 'stripe-signature',
        in: 'header',
        required: true,
        description:
          'Stripe HMAC-SHA256 webhook signature header (`t=<timestamp>,v1=<hex>`) verified against the raw request body using `STRIPE_WEBHOOK_SECRET`.',
        schema: {
          type: 'string',
          minLength: 1,
        },
        example:
          't=1710000000,v1=5257a869e7ecebeda32affa62cdca3fa51cad7e77a0e56ff536d0ce8e108d8bd',
      },
    },
    headers: {
      'X-RateLimit-Limit': {
        description:
          'Maximum number of requests allowed per client IP in the current fixed window.',
        schema: { type: 'integer', minimum: 1 },
        example: 100,
      },
      'X-RateLimit-Remaining': {
        description:
          'Number of requests remaining for the client IP in the current window.',
        schema: { type: 'integer', minimum: 0 },
        example: 99,
      },
      'X-RateLimit-Reset': {
        description: 'Seconds until the current rate-limit window resets.',
        schema: { type: 'integer', minimum: 0 },
        example: 60,
      },
      'Retry-After': {
        description:
          'Seconds the client should wait before retrying after hitting a rate limit (`429`).',
        schema: { type: 'integer', minimum: 1 },
        example: 42,
      },
    },
    schemas: buildSchemas(),
    responses: {
      ValidationError: errorResponse(
        'Validation error or invalid request parameters.',
        400,
        'Validation failed',
        'Bad Request',
        {
          headers: RATE_LIMIT_HEADERS,
          schemaName: 'ValidationErrorResponse',
          example: {
            message: 'Validation failed',
            errors: [
              {
                path: 'email',
                message: 'Please enter a valid email address',
              },
            ],
          },
        },
      ),
      Unauthorized: errorResponse(
        'Missing, invalid, or expired Bearer JWT access token.',
        401,
        'Missing or invalid authorization header',
        'Unauthorized',
        { headers: RATE_LIMIT_HEADERS },
      ),
      Forbidden: errorResponse(
        'Authenticated user lacks the required role for this operation.',
        403,
        'Insufficient permissions',
        'Forbidden',
        { headers: RATE_LIMIT_HEADERS },
      ),
      NotFound: errorResponse(
        'Requested resource was not found or is not accessible to the caller.',
        404,
        'Resource not found',
        'Not Found',
        { headers: RATE_LIMIT_HEADERS },
      ),
      Conflict: errorResponse(
        'Request conflicts with current resource state (e.g., duplicate entity, unavailable seats, invalid status transition, or in-flight idempotency lease).',
        409,
        'Resource conflict',
        'Conflict',
        { headers: RATE_LIMIT_HEADERS },
      ),
      UnprocessableEntity: errorResponse(
        'Idempotency-Key was previously used with a different request payload.',
        422,
        'Idempotency-Key was already used with a different request payload',
        'Unprocessable Entity',
        { headers: RATE_LIMIT_HEADERS },
      ),
      TooManyRequests: errorResponse(
        'Rate limit exceeded for this client IP in the active Redis fixed window.',
        429,
        'ThrottlerException: Too Many Requests',
        'Too Many Requests',
        {
          headers: RATE_LIMITED_429_HEADERS,
          example: {
            statusCode: 429,
            message: 'ThrottlerException: Too Many Requests',
          },
        },
      ),
      BadGateway: errorResponse(
        'Upstream payment provider (Stripe) returned an unexpected error.',
        502,
        'Unable to initialize payment with Stripe. Please try again.',
        'Bad Gateway',
        { headers: RATE_LIMIT_HEADERS },
      ),
      ServiceUnavailable: errorResponse(
        'Required external dependency or Stripe configuration is unavailable.',
        503,
        'Stripe is not configured. Set STRIPE_SECRET_KEY in backend/.env',
        'Service Unavailable',
        { headers: RATE_LIMIT_HEADERS },
      ),
    },
  };
}

function buildPaths(): OpenApiDocument['paths'] {
  return {
    // =========================================================================
    // Health
    // =========================================================================
    '/health': {
      get: {
        operationId: 'getHealth',
        summary: 'Check PostgreSQL and Redis readiness',
        description:
          'Public readiness probe checking PostgreSQL (`SELECT 1`) and Redis (`PING`) connectivity with a 2-second timeout per dependency. Exempt from rate limiting (`@SkipThrottle`).',
        tags: ['Health'],
        responses: {
          '200': jsonResponse(
            'Both PostgreSQL and Redis are reachable.',
            schemaRef('HealthCheckResponse'),
            {
              throttled: false,
              example: {
                status: 'ok',
                timestamp: '2026-06-01T12:00:00.000Z',
                checks: { postgres: 'up', redis: 'up' },
              },
            },
          ),
          '503': jsonResponse(
            'One or more required dependencies (PostgreSQL or Redis) are unavailable.',
            schemaRef('HealthCheckResponse'),
            {
              throttled: false,
              example: {
                status: 'degraded',
                timestamp: '2026-06-01T12:00:00.000Z',
                checks: { postgres: 'up', redis: 'down' },
              },
            },
          ),
        },
      },
    },

    // =========================================================================
    // Auth
    // =========================================================================
    '/auth/register': {
      post: {
        operationId: 'register',
        summary: 'Register a new attendee or organizer account',
        description:
          'Creates a user (`ATTENDEE` default or `ORGANIZER`; `ADMIN` cannot self-register), hashes the password with bcrypt (cost 12), and issues a JWT access token + single-use SHA-256 refresh token.\n\n**Access:** Public.\n**Rate limit:** 5 requests / 60s per IP.',
        tags: ['Auth'],
        requestBody: jsonBody(
          'RegisterRequest',
          'New account registration payload.',
        ),
        responses: {
          '201': jsonResponse(
            'User registered and authenticated.',
            schemaRef('AuthResponse'),
          ),
          '400': responseRef('ValidationError'),
          '409': errorResponse(
            'Email address is already registered.',
            409,
            'Email is already registered',
            'Conflict',
            { headers: RATE_LIMIT_HEADERS },
          ),
          '429': responseRef('TooManyRequests'),
        },
      },
    },

    '/auth/login': {
      post: {
        operationId: 'login',
        summary: 'Authenticate with email and password',
        description:
          'Validates credentials in constant time against bcrypt hash and returns a JWT access token, a single-use refresh token, and the safe user profile.\n\n**Access:** Public.\n**Rate limit:** 10 requests / 60s per IP.',
        tags: ['Auth'],
        requestBody: jsonBody('LoginRequest', 'User credentials.'),
        responses: {
          '200': jsonResponse(
            'Authentication succeeded.',
            schemaRef('AuthResponse'),
          ),
          '400': responseRef('ValidationError'),
          '401': errorResponse(
            'Invalid email or password.',
            401,
            'Invalid email or password',
            'Unauthorized',
            { headers: RATE_LIMIT_HEADERS },
          ),
          '429': responseRef('TooManyRequests'),
        },
      },
    },

    '/auth/refresh': {
      post: {
        operationId: 'refreshTokens',
        summary: 'Rotate refresh token and mint a new token pair',
        description:
          'Atomically deletes the existing SHA-256 refresh token inside a database transaction and issues a fresh access/refresh token pair. Replaying an already-rotated or expired token returns `401`.\n\n**Access:** Public (authenticated by refresh token).\n**Rate limit:** 20 requests / 60s per IP.',
        tags: ['Auth'],
        requestBody: jsonBody(
          'RefreshRequest',
          'Active refresh token to rotate.',
        ),
        responses: {
          '200': jsonResponse(
            'Refresh token rotated; new access and refresh tokens returned.',
            schemaRef('AuthTokens'),
          ),
          '400': responseRef('ValidationError'),
          '401': errorResponse(
            'Invalid, already-rotated, or expired refresh token.',
            401,
            'Invalid refresh token',
            'Unauthorized',
            { headers: RATE_LIMIT_HEADERS },
          ),
          '429': responseRef('TooManyRequests'),
        },
      },
    },

    '/auth/logout': {
      post: {
        operationId: 'logout',
        summary: 'Revoke a refresh token',
        description:
          'Deletes the hashed refresh token from PostgreSQL (idempotent — returns `204` even if the token was already revoked).\n\n**Access:** Public (revokes the provided refresh token).\n**Rate limit:** Global default (100 requests / 60s per IP).',
        tags: ['Auth'],
        requestBody: jsonBody('RefreshRequest', 'Refresh token to revoke.'),
        responses: {
          '204': noContentResponse('Refresh token revoked.'),
          '400': responseRef('ValidationError'),
          '429': responseRef('TooManyRequests'),
        },
      },
    },

    '/auth/me': {
      get: {
        operationId: 'getCurrentUser',
        summary: 'Get the authenticated user profile',
        description:
          'Returns the current authenticated user profile without sensitive fields.\n\n**Roles:** Any authenticated role (`ATTENDEE`, `ORGANIZER`, `ADMIN`).\n**Rate limit:** Global default (100 requests / 60s per IP).',
        tags: ['Auth'],
        security: BEARER_AUTH,
        responses: {
          '200': jsonResponse(
            'Authenticated user profile.',
            schemaRef('AuthUser'),
          ),
          '401': responseRef('Unauthorized'),
          '429': responseRef('TooManyRequests'),
        },
      },
    },

    // =========================================================================
    // Categories
    // =========================================================================
    '/categories': {
      get: {
        operationId: 'getCategories',
        summary: 'List all event categories',
        description:
          'Returns all categories ordered alphabetically by name.\n\n**Access:** Public.\n**Rate limit:** Global default (100 requests / 60s per IP).',
        tags: ['Categories'],
        responses: {
          '200': jsonResponse('List of categories.', {
            type: 'array',
            items: schemaRef('Category'),
          }),
          '429': responseRef('TooManyRequests'),
        },
      },
      post: {
        operationId: 'createCategory',
        summary: 'Create a category',
        description:
          'Creates a new event category and derives its URL slug automatically.\n\n**Roles:** `ADMIN` only.\n**Rate limit:** Global default (100 requests / 60s per IP).',
        tags: ['Categories'],
        security: BEARER_AUTH,
        requestBody: jsonBody('CreateCategoryRequest', 'Category payload.'),
        responses: {
          '201': jsonResponse('Category created.', schemaRef('Category')),
          '400': responseRef('ValidationError'),
          '401': responseRef('Unauthorized'),
          '403': responseRef('Forbidden'),
          '409': errorResponse(
            'A category with the same name or slug already exists.',
            409,
            'Category already exists!',
            'Conflict',
            { headers: RATE_LIMIT_HEADERS },
          ),
          '429': responseRef('TooManyRequests'),
        },
      },
    },

    '/categories/{id}': {
      delete: {
        operationId: 'deleteCategory',
        summary: 'Delete an unused category',
        description:
          'Deletes a category by UUID. Fails with `409` if referenced by any event.\n\n**Roles:** `ADMIN` only.\n**Rate limit:** Global default (100 requests / 60s per IP).',
        tags: ['Categories'],
        security: BEARER_AUTH,
        parameters: [
          uuidPathParam('id', 'Category UUID.', 'Invalid category ID'),
        ],
        responses: {
          '204': noContentResponse('Category deleted.'),
          '400': responseRef('ValidationError'),
          '401': responseRef('Unauthorized'),
          '403': responseRef('Forbidden'),
          '404': errorResponse(
            'Category not found.',
            404,
            'Category not found',
            'Not Found',
            { headers: RATE_LIMIT_HEADERS },
          ),
          '409': errorResponse(
            'Category is referenced by existing events and cannot be deleted.',
            409,
            'Category is used by events and cannot be deleted',
            'Conflict',
            { headers: RATE_LIMIT_HEADERS },
          ),
          '429': responseRef('TooManyRequests'),
        },
      },
    },

    // =========================================================================
    // Venues
    // =========================================================================
    '/venues': {
      get: {
        operationId: 'getVenues',
        summary: 'List venues with optional filters',
        description:
          'Returns venues ordered by name with a fixed page size of 20 items per page.\n\n**Access:** Public.\n**Rate limit:** Global default (100 requests / 60s per IP).',
        tags: ['Venues'],
        parameters: zodObjectToQueryParameters(venueQuerySchema, {
          city: 'Case-insensitive exact city filter.',
          area: 'Case-insensitive exact area/neighborhood filter.',
          search:
            'Case-insensitive partial match across name, area, and street.',
          page: '1-indexed page number (fixed 20 items per page).',
        }),
        responses: {
          '200': jsonResponse('List of venues.', {
            type: 'array',
            items: schemaRef('Venue'),
          }),
          '400': responseRef('ValidationError'),
          '429': responseRef('TooManyRequests'),
        },
      },
      post: {
        operationId: 'createVenue',
        summary: 'Create a venue',
        description:
          'Creates a new event venue.\n\n**Roles:** `ADMIN` only.\n**Rate limit:** Global default (100 requests / 60s per IP).',
        tags: ['Venues'],
        security: BEARER_AUTH,
        requestBody: jsonBody('CreateVenueRequest', 'Venue creation payload.'),
        responses: {
          '201': jsonResponse('Venue created.', schemaRef('Venue')),
          '400': responseRef('ValidationError'),
          '401': responseRef('Unauthorized'),
          '403': responseRef('Forbidden'),
          '429': responseRef('TooManyRequests'),
        },
      },
    },

    '/venues/{id}': {
      get: {
        operationId: 'getVenue',
        summary: 'Get venue details by ID',
        description:
          'Returns full address and capacity details for a single venue.\n\n**Access:** Public.\n**Rate limit:** Global default (100 requests / 60s per IP).',
        tags: ['Venues'],
        parameters: [uuidPathParam('id', 'Venue UUID.', 'Invalid venue ID')],
        responses: {
          '200': jsonResponse('Venue details.', schemaRef('Venue')),
          '400': responseRef('ValidationError'),
          '404': errorResponse(
            'Venue not found.',
            404,
            'Venue not found',
            'Not Found',
            { headers: RATE_LIMIT_HEADERS },
          ),
          '429': responseRef('TooManyRequests'),
        },
      },
      patch: {
        operationId: 'updateVenue',
        summary: 'Update a venue',
        description:
          'Partially updates venue metadata (at least one field must be supplied; nullable fields can be cleared with `null`).\n\n**Roles:** `ADMIN` only.\n**Rate limit:** Global default (100 requests / 60s per IP).',
        tags: ['Venues'],
        security: BEARER_AUTH,
        parameters: [uuidPathParam('id', 'Venue UUID.', 'Invalid venue ID')],
        requestBody: jsonBody(
          'UpdateVenueRequest',
          'Partial venue update payload.',
        ),
        responses: {
          '200': jsonResponse('Updated venue.', schemaRef('Venue')),
          '400': responseRef('ValidationError'),
          '401': responseRef('Unauthorized'),
          '403': responseRef('Forbidden'),
          '404': errorResponse(
            'Venue not found.',
            404,
            'Venue not found',
            'Not Found',
            { headers: RATE_LIMIT_HEADERS },
          ),
          '429': responseRef('TooManyRequests'),
        },
      },
      delete: {
        operationId: 'deleteVenue',
        summary: 'Delete an unused venue',
        description:
          'Deletes a venue by UUID. Fails with `409` if referenced by any event.\n\n**Roles:** `ADMIN` only.\n**Rate limit:** Global default (100 requests / 60s per IP).',
        tags: ['Venues'],
        security: BEARER_AUTH,
        parameters: [uuidPathParam('id', 'Venue UUID.', 'Invalid venue ID')],
        responses: {
          '204': noContentResponse('Venue deleted.'),
          '400': responseRef('ValidationError'),
          '401': responseRef('Unauthorized'),
          '403': responseRef('Forbidden'),
          '404': errorResponse(
            'Venue not found.',
            404,
            'Venue not found',
            'Not Found',
            { headers: RATE_LIMIT_HEADERS },
          ),
          '409': errorResponse(
            'Venue is referenced by existing events and cannot be deleted.',
            409,
            'Venue is used by events and cannot be deleted',
            'Conflict',
            { headers: RATE_LIMIT_HEADERS },
          ),
          '429': responseRef('TooManyRequests'),
        },
      },
    },

    // =========================================================================
    // Events
    // =========================================================================
    '/events': {
      get: {
        operationId: 'getEvents',
        summary: 'Browse published events',
        description:
          'Lists `PUBLISHED` events with search, category, date-range, price, location, accessibility, sorting, and pagination filters.\n\n**Access:** Public.\n**Rate limit:** Global default (100 requests / 60s per IP).',
        tags: ['Events'],
        parameters: zodObjectToQueryParameters(eventQuerySchema, {
          search:
            'Case-insensitive partial match across title, description, venue name, and organizer name.',
          category: 'Category slug or exact name (case-insensitive).',
          from: 'Lower bound for event `startsAt` (ISO 8601 datetime with timezone offset).',
          to: 'Upper bound for event `startsAt` (must be on or after `from`).',
          maxPrice: 'Maximum `minPrice` threshold in EGP (0–100,000).',
          city: 'Case-insensitive exact venue city filter.',
          area: 'Case-insensitive exact venue area filter.',
          accessible:
            'Filter wheelchair-accessible events (`"true"` or `"false"`).',
          sort: 'Result ordering (`recommended`, `date`, `price-low`, `price-high`).',
          page: '1-indexed page number (default 1, max 1000).',
          limit: 'Page size (default 20, max 50).',
        }),
        responses: {
          '200': jsonResponse('List of published events.', {
            type: 'array',
            items: schemaRef('Event'),
          }),
          '400': responseRef('ValidationError'),
          '429': responseRef('TooManyRequests'),
        },
      },
      post: {
        operationId: 'createEvent',
        summary: 'Create a draft event with generated seat grid',
        description:
          'Creates a new `DRAFT` event atomically with `Standard` and `VIP` ticket classes and a `rows × columns` seat grid (rows A–B assigned to `VIP`, remaining rows assigned to `Standard`).\n\n**Roles:** `ORGANIZER`, `ADMIN`.\n**Rate limit:** Global default (100 requests / 60s per IP).',
        tags: ['Events'],
        security: BEARER_AUTH,
        requestBody: jsonBody('CreateEventRequest', 'Event creation payload.'),
        responses: {
          '201': jsonResponse('Draft event created.', schemaRef('Event')),
          '400': responseRef('ValidationError'),
          '401': responseRef('Unauthorized'),
          '403': responseRef('Forbidden'),
          '409': errorResponse(
            'Generated slug collided with an existing event.',
            409,
            'An event with this slug already exists; please try again',
            'Conflict',
            { headers: RATE_LIMIT_HEADERS },
          ),
          '429': responseRef('TooManyRequests'),
        },
      },
    },

    '/events/manage': {
      get: {
        operationId: 'getManagedEvents',
        summary: 'List organizer-owned (or all) events for management',
        description:
          'Lists events across all statuses (`DRAFT`, `PUBLISHED`, `CANCELLED`). `ORGANIZER` users see only their own events; `ADMIN` users see all events.\n\n**Roles:** `ORGANIZER`, `ADMIN`.\n**Rate limit:** Global default (100 requests / 60s per IP).',
        tags: ['Events'],
        security: BEARER_AUTH,
        parameters: zodObjectToQueryParameters(organizerEventQuerySchema, {
          status:
            'Filter by event lifecycle status (`DRAFT`, `PUBLISHED`, `CANCELLED`).',
          search:
            'Case-insensitive partial match across title, description, venue name, and organizer name.',
          page: '1-indexed page number (default 1, max 1000).',
          limit: 'Page size (default 20, max 50).',
        }),
        responses: {
          '200': jsonResponse('List of managed events.', {
            type: 'array',
            items: schemaRef('Event'),
          }),
          '400': responseRef('ValidationError'),
          '401': responseRef('Unauthorized'),
          '403': responseRef('Forbidden'),
          '429': responseRef('TooManyRequests'),
        },
      },
    },

    '/events/manage/{id}': {
      get: {
        operationId: 'getManagedEvent',
        summary: 'Get organizer event detail with live seat summary',
        description:
          'Returns full event details (including `DRAFT` and `CANCELLED` events) along with aggregated `seatSummary` counts. `ORGANIZER` callers may only view their own events; `ADMIN` may view any event.\n\n**Roles:** `ORGANIZER`, `ADMIN`.\n**Rate limit:** Global default (100 requests / 60s per IP).',
        tags: ['Events'],
        security: BEARER_AUTH,
        parameters: [uuidPathParam('id', 'Event UUID.', 'Invalid event ID')],
        responses: {
          '200': jsonResponse(
            'Managed event detail with seat summary.',
            schemaRef('OrganizerEventDetail'),
          ),
          '400': responseRef('ValidationError'),
          '401': responseRef('Unauthorized'),
          '403': responseRef('Forbidden'),
          '404': errorResponse(
            'Event not found or not owned by the authenticated organizer.',
            404,
            'Event not found',
            'Not Found',
            { headers: RATE_LIMIT_HEADERS },
          ),
          '429': responseRef('TooManyRequests'),
        },
      },
    },

    '/events/{idOrSlug}': {
      get: {
        operationId: 'getEvent',
        summary: 'Get a published event by UUID or slug',
        description:
          'Looks up a single `PUBLISHED` event by UUID or URL slug. Draft and cancelled events return `404`.\n\n**Access:** Public.\n**Rate limit:** Global default (100 requests / 60s per IP).',
        tags: ['Events'],
        parameters: [
          idOrSlugPathParam(
            'idOrSlug',
            'Event UUID or lowercase hyphenated slug.',
          ),
        ],
        responses: {
          '200': jsonResponse('Published event details.', schemaRef('Event')),
          '400': responseRef('ValidationError'),
          '404': errorResponse(
            'Published event not found.',
            404,
            'Event not found',
            'Not Found',
            { headers: RATE_LIMIT_HEADERS },
          ),
          '429': responseRef('TooManyRequests'),
        },
      },
    },

    '/events/{id}': {
      patch: {
        operationId: 'updateEvent',
        summary: 'Update an event (row-locked)',
        description:
          'Locks the event row (`SELECT ... FOR UPDATE`) and updates mutable fields. Updating `rows`/`columns` on a `DRAFT` event regenerates the seat grid. On `PUBLISHED` events, `rows`, `columns`, `price`, and `vipPrice` are immutable (`409`), and `venueId`/`description` cannot be removed (`400`). `CANCELLED` events cannot be updated (`409`).\n\n**Roles:** `ORGANIZER` (owner), `ADMIN`.\n**Rate limit:** Global default (100 requests / 60s per IP).',
        tags: ['Events'],
        security: BEARER_AUTH,
        parameters: [uuidPathParam('id', 'Event UUID.', 'Invalid event ID')],
        requestBody: jsonBody(
          'UpdateEventRequest',
          'Partial event update payload.',
        ),
        responses: {
          '200': jsonResponse('Updated event.', schemaRef('Event')),
          '400': responseRef('ValidationError'),
          '401': responseRef('Unauthorized'),
          '403': responseRef('Forbidden'),
          '404': errorResponse(
            'Event not found or not owned by the authenticated organizer.',
            404,
            'Event not found',
            'Not Found',
            { headers: RATE_LIMIT_HEADERS },
          ),
          '409': errorResponse(
            'Cancelled event cannot be updated, or seating layout/prices cannot change after publishing.',
            409,
            'Seating layout and ticket prices cannot be changed after publishing',
            'Conflict',
            { headers: RATE_LIMIT_HEADERS },
          ),
          '429': responseRef('TooManyRequests'),
        },
      },
      delete: {
        operationId: 'deleteEvent',
        summary: 'Delete a draft event',
        description:
          'Locks the event row (`FOR UPDATE`) and deletes a `DRAFT` event along with its seats and ticket classes. Published or cancelled events cannot be deleted (`409`).\n\n**Roles:** `ORGANIZER` (owner), `ADMIN`.\n**Rate limit:** Global default (100 requests / 60s per IP).',
        tags: ['Events'],
        security: BEARER_AUTH,
        parameters: [uuidPathParam('id', 'Event UUID.', 'Invalid event ID')],
        responses: {
          '204': noContentResponse('Draft event deleted.'),
          '400': responseRef('ValidationError'),
          '401': responseRef('Unauthorized'),
          '403': responseRef('Forbidden'),
          '404': errorResponse(
            'Event not found or not owned by the authenticated organizer.',
            404,
            'Event not found',
            'Not Found',
            { headers: RATE_LIMIT_HEADERS },
          ),
          '409': errorResponse(
            'Only draft events can be deleted; cancel published events instead.',
            409,
            'Only draft events can be deleted; cancel published events instead',
            'Conflict',
            { headers: RATE_LIMIT_HEADERS },
          ),
          '429': responseRef('TooManyRequests'),
        },
      },
    },

    '/events/{id}/publish': {
      patch: {
        operationId: 'publishEvent',
        summary: 'Publish a draft event',
        description:
          'Transitions an owned `DRAFT` event to `PUBLISHED` inside a row-locked transaction. Requires a future `startsAt`, assigned `venueId`, and non-empty `description`.\n\n**Roles:** `ORGANIZER` (owner), `ADMIN`.\n**Rate limit:** Global default (100 requests / 60s per IP).',
        tags: ['Events'],
        security: BEARER_AUTH,
        parameters: [uuidPathParam('id', 'Event UUID.', 'Invalid event ID')],
        responses: {
          '200': jsonResponse('Event published.', schemaRef('Event')),
          '400': errorResponse(
            'Event is missing required publish fields (venue, description, or future start time).',
            400,
            'Venue is required before publishing',
            'Bad Request',
            { headers: RATE_LIMIT_HEADERS },
          ),
          '401': responseRef('Unauthorized'),
          '403': responseRef('Forbidden'),
          '404': errorResponse(
            'Event not found or not owned by the authenticated organizer.',
            404,
            'Event not found',
            'Not Found',
            { headers: RATE_LIMIT_HEADERS },
          ),
          '409': errorResponse(
            'Event is already published or has been cancelled.',
            409,
            'Event is already published',
            'Conflict',
            { headers: RATE_LIMIT_HEADERS },
          ),
          '429': responseRef('TooManyRequests'),
        },
      },
    },

    '/events/{id}/cancel': {
      patch: {
        operationId: 'cancelEvent',
        summary: 'Cancel a published event',
        description:
          'Transitions an owned `PUBLISHED` event to `CANCELLED` inside a row-locked transaction. Draft events cannot be cancelled (`409`; delete them instead).\n\n**Roles:** `ORGANIZER` (owner), `ADMIN`.\n**Rate limit:** Global default (100 requests / 60s per IP).',
        tags: ['Events'],
        security: BEARER_AUTH,
        parameters: [uuidPathParam('id', 'Event UUID.', 'Invalid event ID')],
        responses: {
          '200': jsonResponse('Event cancelled.', schemaRef('Event')),
          '400': responseRef('ValidationError'),
          '401': responseRef('Unauthorized'),
          '403': responseRef('Forbidden'),
          '404': errorResponse(
            'Event not found or not owned by the authenticated organizer.',
            404,
            'Event not found',
            'Not Found',
            { headers: RATE_LIMIT_HEADERS },
          ),
          '409': errorResponse(
            'Event is already cancelled or is still a draft.',
            409,
            'Draft events cannot be cancelled; delete them instead',
            'Conflict',
            { headers: RATE_LIMIT_HEADERS },
          ),
          '429': responseRef('TooManyRequests'),
        },
      },
    },

    // =========================================================================
    // Seats
    // =========================================================================
    '/events/{eventId}/seats': {
      get: {
        operationId: 'getEventSeats',
        summary: 'Get live seat map for a published event',
        description:
          'Returns grid dimensions, seat availability summary, ticket classes, and all seats ordered by row and seat number for a `PUBLISHED` event. Real-time seat status deltas are broadcast on Socket.IO namespace `/seats` (`event:join` / `seats:updated`).\n\n**Access:** Public.\n**Rate limit:** Global default (100 requests / 60s per IP).',
        tags: ['Seats'],
        parameters: [
          idOrSlugPathParam(
            'eventId',
            'Published event UUID or lowercase hyphenated slug.',
          ),
        ],
        responses: {
          '200': jsonResponse(
            'Live seat grid and availability summary.',
            schemaRef('EventSeatsResponse'),
          ),
          '400': responseRef('ValidationError'),
          '404': errorResponse(
            'Published event not found.',
            404,
            'Event not found',
            'Not Found',
            { headers: RATE_LIMIT_HEADERS },
          ),
          '429': responseRef('TooManyRequests'),
        },
      },
    },

    // =========================================================================
    // Holds
    // =========================================================================
    '/holds': {
      get: {
        operationId: 'getHolds',
        summary: 'List active seat holds for the authenticated user',
        description:
          'Returns unexpired `PENDING` seat holds belonging to the authenticated user, ordered by earliest `expiresAt` first.\n\n**Roles:** Any authenticated role (`ATTENDEE`, `ORGANIZER`, `ADMIN`).\n**Rate limit:** Global default (100 requests / 60s per IP).',
        tags: ['Holds'],
        security: BEARER_AUTH,
        parameters: zodObjectToQueryParameters(holdQuerySchema, {
          eventId:
            'Optional event UUID to filter active holds for a single event.',
        }),
        responses: {
          '200': jsonResponse('List of active holds.', {
            type: 'array',
            items: schemaRef('SeatHold'),
          }),
          '400': responseRef('ValidationError'),
          '401': responseRef('Unauthorized'),
          '429': responseRef('TooManyRequests'),
        },
      },
      post: {
        operationId: 'createHold',
        summary:
          'Reserve seats with a time-bound hold (idempotent & concurrency-safe)',
        description:
          'Atomically reserves 1–10 seats for `HOLD_TTL_SECONDS` (default 600s) using a per-user/event PostgreSQL advisory lock (`pg_advisory_xact_lock`), `Event` `FOR SHARE`, and deterministically sorted `Seat` rows (`ORDER BY id ASC FOR UPDATE`) to guarantee zero overselling and zero deadlocks. Calculates a 5% platform service fee in integer piasters, enqueues a delayed BullMQ expiry job, and broadcasts `seats:updated` (`HELD`) post-commit.\n\nRequires an `Idempotency-Key` header: duplicate retries with the same payload replay the cached `201` response without re-holding seats or re-broadcasting.\n\n**Roles:** Any authenticated role (`ATTENDEE`, `ORGANIZER`, `ADMIN`).\n**Rate limit:** 30 requests / 60s per IP.',
        tags: ['Holds'],
        security: BEARER_AUTH,
        parameters: [paramRef('IdempotencyKeyHeader')],
        requestBody: jsonBody(
          'CreateHoldRequest',
          'Event ID and 1–10 distinct seat UUIDs to hold.',
        ),
        responses: {
          '201': jsonResponse(
            'Seats held (or replayed from completed idempotency record).',
            schemaRef('SeatHold'),
          ),
          '400': responseRef('ValidationError'),
          '401': responseRef('Unauthorized'),
          '404': errorResponse(
            'Event not found or one or more seat IDs do not belong to this event.',
            404,
            'One or more requested seats do not belong to this event',
            'Not Found',
            { headers: RATE_LIMIT_HEADERS },
          ),
          '409': errorResponse(
            'Seats already held/booked, per-user event hold limit (10 seats) exceeded, or another request with the same Idempotency-Key is currently in flight.',
            409,
            'One or more selected seats are unavailable',
            'Conflict',
            { headers: RATE_LIMIT_HEADERS },
          ),
          '422': responseRef('UnprocessableEntity'),
          '429': responseRef('TooManyRequests'),
        },
      },
    },

    '/holds/{id}': {
      get: {
        operationId: 'getHold',
        summary: 'Get a specific seat hold owned by the caller',
        description:
          'Returns details for a hold owned by the authenticated user. Applies a read-time expiry check so an overdue `PENDING` hold is reported as `EXPIRED` even before the background expiry job runs.\n\n**Roles:** Hold owner (`ATTENDEE`, `ORGANIZER`, `ADMIN`).\n**Rate limit:** Global default (100 requests / 60s per IP).',
        tags: ['Holds'],
        security: BEARER_AUTH,
        parameters: [
          uuidPathParam('id', 'Hold (Booking) UUID.', 'Invalid hold ID'),
        ],
        responses: {
          '200': jsonResponse('Seat hold details.', schemaRef('SeatHold')),
          '400': responseRef('ValidationError'),
          '401': responseRef('Unauthorized'),
          '404': errorResponse(
            'Hold not found or not owned by the authenticated user.',
            404,
            'Hold not found',
            'Not Found',
            { headers: RATE_LIMIT_HEADERS },
          ),
          '429': responseRef('TooManyRequests'),
        },
      },
      delete: {
        operationId: 'deleteHold',
        summary: 'Release an active seat hold',
        description:
          'Atomically locks the hold and its seats (`ORDER BY id ASC FOR UPDATE`), marks the hold `CANCELLED` (or `EXPIRED` if already past deadline), releases seats back to `AVAILABLE`, removes the delayed BullMQ expiry job best-effort, and emits `seats:updated` (`AVAILABLE`). Naturally idempotent (`204` if already cancelled or expired).\n\n**Roles:** Hold owner (`ATTENDEE`, `ORGANIZER`, `ADMIN`).\n**Rate limit:** Global default (100 requests / 60s per IP).',
        tags: ['Holds'],
        security: BEARER_AUTH,
        parameters: [
          uuidPathParam('id', 'Hold (Booking) UUID.', 'Invalid hold ID'),
        ],
        responses: {
          '204': noContentResponse(
            'Hold released (or already cancelled/expired).',
          ),
          '400': responseRef('ValidationError'),
          '401': responseRef('Unauthorized'),
          '404': errorResponse(
            'Hold not found or not owned by the authenticated user.',
            404,
            'Hold not found',
            'Not Found',
            { headers: RATE_LIMIT_HEADERS },
          ),
          '409': errorResponse(
            'Cannot release a booking that has already been confirmed.',
            409,
            'Cannot release a confirmed booking',
            'Conflict',
            { headers: RATE_LIMIT_HEADERS },
          ),
          '429': responseRef('TooManyRequests'),
        },
      },
    },

    // =========================================================================
    // Bookings & Checkout
    // =========================================================================
    '/bookings': {
      get: {
        operationId: 'getBookings',
        summary: 'List bookings belonging to the authenticated user',
        description:
          'Returns the authenticated user’s bookings with nested event summary, seats, issued QR tickets, and latest payment record, ordered newest first.\n\n**Roles:** Any authenticated role (`ATTENDEE`, `ORGANIZER`, `ADMIN`).\n**Rate limit:** Global default (100 requests / 60s per IP).',
        tags: ['Bookings'],
        security: BEARER_AUTH,
        parameters: zodObjectToQueryParameters(bookingQuerySchema, {
          status:
            'Filter by booking status (`PENDING`, `CONFIRMED`, `CANCELLED`, `EXPIRED`). Defaults to `CONFIRMED` when omitted.',
          timeframe:
            'Filter by event start time relative to now (`upcoming` or `past`).',
          page: '1-indexed page number (default 1, max 1000).',
          limit: 'Page size (default 20, max 50).',
        }),
        responses: {
          '200': jsonResponse('List of user bookings.', {
            type: 'array',
            items: schemaRef('Booking'),
          }),
          '400': responseRef('ValidationError'),
          '401': responseRef('Unauthorized'),
          '429': responseRef('TooManyRequests'),
        },
      },
    },

    '/bookings/manage': {
      get: {
        operationId: 'getManagedBookings',
        summary:
          'List bookings for organizer events (or all events for admins)',
        description:
          'Returns attendee bookings for events owned by the authenticated `ORGANIZER`, or across all events for `ADMIN`.\n\n**Roles:** `ORGANIZER`, `ADMIN`.\n**Rate limit:** Global default (100 requests / 60s per IP).',
        tags: ['Bookings'],
        security: BEARER_AUTH,
        parameters: zodObjectToQueryParameters(organizerBookingQuerySchema, {
          eventId: 'Filter bookings to a single event UUID.',
          status:
            'Filter by booking status (`PENDING`, `CONFIRMED`, `CANCELLED`, `EXPIRED`). Defaults to `CONFIRMED` when omitted.',
          search:
            'Case-insensitive partial match across attendee name, attendee email, and booking ID.',
          page: '1-indexed page number (default 1, max 1000).',
          limit: 'Page size (default 20, max 50).',
        }),
        responses: {
          '200': jsonResponse('List of managed bookings.', {
            type: 'array',
            items: schemaRef('Booking'),
          }),
          '400': responseRef('ValidationError'),
          '401': responseRef('Unauthorized'),
          '403': responseRef('Forbidden'),
          '429': responseRef('TooManyRequests'),
        },
      },
    },

    '/bookings/{id}': {
      get: {
        operationId: 'getBooking',
        summary: 'Get a single booking with seats, tickets, and latest payment',
        description:
          'Returns full booking details including nested event summary, seats, QR tickets, and latest payment. Accessible to the booking owner, the event’s `ORGANIZER`, or `ADMIN`.\n\n**Roles:** Booking owner, event `ORGANIZER`, or `ADMIN`.\n**Rate limit:** Global default (100 requests / 60s per IP).',
        tags: ['Bookings'],
        security: BEARER_AUTH,
        parameters: [
          uuidPathParam('id', 'Booking UUID.', 'Invalid booking ID'),
        ],
        responses: {
          '200': jsonResponse('Booking details.', schemaRef('Booking')),
          '400': responseRef('ValidationError'),
          '401': responseRef('Unauthorized'),
          '404': errorResponse(
            'Booking not found or caller is not authorized to view it.',
            404,
            'Booking not found',
            'Not Found',
            { headers: RATE_LIMIT_HEADERS },
          ),
          '429': responseRef('TooManyRequests'),
        },
      },
    },

    '/bookings/{id}/payment-intent': {
      post: {
        operationId: 'createPaymentIntent',
        summary: 'Create or reuse a Stripe PaymentIntent for an active hold',
        description:
          'Initiates Stripe checkout for an active `PENDING` hold owned by the caller. Uses `IdempotencyService.executeExternal` with the required `Idempotency-Key` header, locks the hold row (`FOR UPDATE`), optionally updates attendee contact info, creates or reuses a Stripe `PaymentIntent` (amount in EGP piasters), and persists a `PENDING` `Payment` row.\n\n**Roles:** Hold/booking owner (`ATTENDEE`, `ORGANIZER`, `ADMIN`).\n**Rate limit:** 15 requests / 60s per IP.',
        tags: ['Bookings'],
        security: BEARER_AUTH,
        parameters: [
          uuidPathParam(
            'id',
            'Active hold (Booking) UUID.',
            'Invalid booking ID',
          ),
          paramRef('IdempotencyKeyHeader'),
        ],
        requestBody: jsonBody(
          'CreatePaymentIntentRequest',
          'Optional attendee contact overrides applied before checkout.',
          false,
        ),
        responses: {
          '200': jsonResponse(
            'Stripe PaymentIntent created or reused (or replayed via Idempotency-Key).',
            schemaRef('PaymentIntentResponse'),
          ),
          '400': responseRef('ValidationError'),
          '401': responseRef('Unauthorized'),
          '404': errorResponse(
            'Booking hold not found for the authenticated user.',
            404,
            'Booking hold not found',
            'Not Found',
            { headers: RATE_LIMIT_HEADERS },
          ),
          '409': errorResponse(
            'Hold is expired, cancelled, or already confirmed; event is no longer published; payment already succeeded/processing; or identical Idempotency-Key request is in flight.',
            409,
            'This seat hold has expired',
            'Conflict',
            { headers: RATE_LIMIT_HEADERS },
          ),
          '422': responseRef('UnprocessableEntity'),
          '429': responseRef('TooManyRequests'),
          '502': responseRef('BadGateway'),
          '503': responseRef('ServiceUnavailable'),
        },
      },
    },

    // =========================================================================
    // Webhooks
    // =========================================================================
    '/webhooks/stripe': {
      post: {
        operationId: 'handleStripeWebhook',
        summary: 'Receive and verify signed Stripe payment webhooks',
        description:
          'Verifies the HMAC `stripe-signature` header against the raw request body using `STRIPE_WEBHOOK_SECRET`. On `payment_intent.succeeded`, atomically confirms the booking, transitions held seats to `BOOKED`, issues QR tickets, cancels the BullMQ expiry job, and emits `seats:updated` (`BOOKED`) — or issues an idempotent Stripe auto-refund if the hold already expired/cancelled. On `payment_intent.payment_failed`, marks the payment `FAILED` while keeping the active hold alive for retry.\n\n**Access:** Stripe webhook delivery (HMAC signature authentication; no Bearer JWT).\n**Rate limit:** Exempt (`@SkipThrottle`).',
        tags: ['Webhooks'],
        parameters: [paramRef('StripeSignatureHeader')],
        requestBody: {
          description: 'Raw Stripe webhook event JSON payload.',
          required: true,
          content: jsonContent(schemaRef('StripeWebhookEvent')),
        },
        responses: {
          '200': jsonResponse(
            'Webhook verified and processed (or safely ignored as duplicate/unhandled event type).',
            schemaRef('StripeWebhookAckResponse'),
            {
              throttled: false,
              example: { received: true },
            },
          ),
          '400': errorResponse(
            'Missing stripe-signature header, missing raw request body, or invalid Stripe HMAC signature.',
            400,
            'Invalid Stripe webhook signature',
            'Bad Request',
          ),
          '502': errorResponse(
            'Stripe refund API failed while processing an automatic late-payment refund.',
            502,
            'Unable to process refund with Stripe',
            'Bad Gateway',
          ),
          '503': errorResponse(
            'Stripe webhook signing secret (`STRIPE_WEBHOOK_SECRET`) is not configured.',
            503,
            'Stripe webhook secret is not configured. Set STRIPE_WEBHOOK_SECRET in backend/.env',
            'Service Unavailable',
          ),
        },
      },
    },
  };
}

export function buildOpenApiDocument(
  options: BuildOpenApiDocumentOptions = {},
): OpenApiDocument {
  const serverUrl =
    options.serverUrl ?? `http://localhost:${options.port ?? 3001}`;
  const version = options.version ?? '1.0.0';

  return {
    openapi: '3.1.0',
    jsonSchemaDialect: 'https://json-schema.org/draft/2020-12/schema',
    info: {
      title: 'EventFlow API',
      version,
      description: [
        'Production-oriented event ticketing and concurrency-safe seat-reservation API built with NestJS 12, PostgreSQL, Prisma, Redis, BullMQ, Stripe, Socket.IO, and Zod v4.',
        '',
        '### Key Architectural Guarantees',
        '- **Zero Overselling & Deadlock Prevention:** Seat holds and booking confirmations run inside PostgreSQL interactive transactions with `SELECT ... FOR UPDATE` on deterministically sorted seat IDs (`ORDER BY id ASC`) and per-user/event advisory locks (`pg_advisory_xact_lock`).',
        '- **Idempotent Mutations:** `POST /holds` and `POST /bookings/{id}/payment-intent` require an `Idempotency-Key` header backed by PostgreSQL (`IdempotencyRecord`) with 24h replay, `409` in-flight lease protection, and `422` payload mismatch detection.',
        '- **Two-Phase Reservation Lifecycle:** Seat holds reserve seats for `HOLD_TTL_SECONDS` (default 600s) with delayed BullMQ expiry jobs plus a 60s safety-net sweeper.',
        '- **Real-Time Seat Updates:** Live seat deltas (`HELD`, `AVAILABLE`, `BOOKED`) are emitted post-commit over Socket.IO namespace `/seats` (`event:join`, `event:leave`, `seats:updated`).',
        '- **Authentication & RBAC:** Bearer JWT access tokens with atomic single-use SHA-256 refresh token rotation and role guards (`ATTENDEE`, `ORGANIZER`, `ADMIN`).',
        '- **Rate Limiting:** Redis-backed fixed-window rate limiting (`100 req / 60s` global default, stricter per-route limits on auth, holds, and checkout; `GET /health` and `POST /webhooks/stripe` exempt).',
      ].join('\n'),
    },
    servers: [
      {
        url: serverUrl,
        description: 'EventFlow API server',
      },
    ],
    tags: [
      { name: 'Health', description: 'PostgreSQL & Redis readiness probe' },
      {
        name: 'Auth',
        description:
          'Registration, login, JWT session, and refresh token rotation',
      },
      {
        name: 'Categories',
        description: 'Event category catalog and admin management',
      },
      { name: 'Venues', description: 'Venue directory and admin CRUD' },
      {
        name: 'Events',
        description:
          'Public event discovery and organizer lifecycle management',
      },
      { name: 'Seats', description: 'Live seat map and availability summary' },
      {
        name: 'Holds',
        description:
          'Concurrency-safe, time-bound, idempotent seat reservations',
      },
      {
        name: 'Bookings',
        description:
          'Stripe checkout PaymentIntents, attendee bookings, and QR tickets',
      },
      {
        name: 'Webhooks',
        description: 'HMAC-verified Stripe payment lifecycle webhooks',
      },
    ],
    paths: buildPaths(),
    components: buildComponents(),
  };
}
