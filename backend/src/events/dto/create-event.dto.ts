import { z } from 'zod';
import { normalizedUuidSchema } from '../../common/dto/uuid.dto.js';

export const isoDateTimeSchema = z.iso
  .datetime({
    offset: true,
    message: 'Must be a valid ISO 8601 datetime with timezone',
  })
  .transform((value) => new Date(value));

export const coverImageUrlSchema = z
  .string()
  .trim()
  .max(500, 'Cover image URL must be at most 500 characters')
  .refine(
    (value) => value.startsWith('/') || /^https?:\/\/.+/.test(value),
    'Cover image URL must be an http(s) URL or relative path',
  );

export const ticketPriceSchema = z
  .number()
  .min(1, 'Price must be at least EGP 1')
  .max(10_000, 'Price must be at most EGP 10,000')
  .refine(
    (value) => Number(value.toFixed(2)) === value,
    'Price can have at most 2 decimal places',
  );

export const eventFieldSchemas = {
  title: z
    .string()
    .trim()
    .min(3, 'Event title must be at least 3 characters')
    .max(120, 'Event title must be at most 120 characters'),
  description: z
    .string()
    .trim()
    .min(20, 'Description must be at least 20 characters')
    .max(5000, 'Description must be at most 5000 characters'),
  coverImageUrl: coverImageUrlSchema,
  doorsAt: isoDateTimeSchema,
  startsAt: isoDateTimeSchema,
  endsAt: isoDateTimeSchema,
  rows: z
    .number()
    .int('Rows must be a whole number')
    .min(3, 'Rows must be between 3 and 26')
    .max(26, 'Rows must be between 3 and 26'),
  columns: z
    .number()
    .int('Columns must be a whole number')
    .min(2, 'Columns must be between 2 and 20')
    .max(20, 'Columns must be between 2 and 20'),
  price: ticketPriceSchema,
  vipPrice: ticketPriceSchema,
  accessible: z.boolean(),
  categoryId: normalizedUuidSchema('Invalid category ID'),
  venueId: normalizedUuidSchema('Invalid venue ID'),
};

export const createEventSchema = z
  .object({
    title: eventFieldSchemas.title,
    description: eventFieldSchemas.description.optional(),
    coverImageUrl: eventFieldSchemas.coverImageUrl.optional(),
    doorsAt: eventFieldSchemas.doorsAt.optional(),
    startsAt: eventFieldSchemas.startsAt,
    endsAt: eventFieldSchemas.endsAt.optional(),
    rows: eventFieldSchemas.rows,
    columns: eventFieldSchemas.columns,
    price: eventFieldSchemas.price,
    vipPrice: eventFieldSchemas.vipPrice,
    accessible: eventFieldSchemas.accessible.default(false),
    categoryId: eventFieldSchemas.categoryId.optional(),
    venueId: eventFieldSchemas.venueId.optional(),
  })
  .superRefine((data, ctx) => {
    if (data.doorsAt && data.doorsAt > data.startsAt) {
      ctx.addIssue({
        code: 'custom',
        path: ['doorsAt'],
        message: 'Doors open time must be on or before the event start time',
      });
    }

    if (data.endsAt && data.endsAt <= data.startsAt) {
      ctx.addIssue({
        code: 'custom',
        path: ['endsAt'],
        message: 'End time must be after the event start time',
      });
    }

    if (data.vipPrice < data.price) {
      ctx.addIssue({
        code: 'custom',
        path: ['vipPrice'],
        message: 'VIP price must be greater than or equal to Standard price',
      });
    }
  });

export type CreateEventDto = z.infer<typeof createEventSchema>;
