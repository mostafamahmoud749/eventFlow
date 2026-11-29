import { z } from 'zod';
import { isoDateTimeSchema } from './create-event.dto.js';

const optionalStringFilter = z
  .string()
  .trim()
  .max(100, 'Filter value must be at most 100 characters')
  .transform((value) => (value.length > 0 ? value : undefined))
  .optional();

const emptyToUndefined = (value: unknown) =>
  value === '' || value === undefined ? undefined : value;

const optionalDateFilter = z.preprocess(
  emptyToUndefined,
  isoDateTimeSchema.optional(),
);

const optionalNumberFilter = z.preprocess(
  emptyToUndefined,
  z.coerce
    .number()
    .min(0, 'Price must be at least 0')
    .max(100_000, 'Price must be at most 100,000')
    .optional(),
);

const optionalBooleanFilter = z.preprocess(
  emptyToUndefined,
  z
    .enum(['true', 'false'])
    .transform((value) => value === 'true')
    .optional(),
);

export const eventQuerySchema = z
  .object({
    search: optionalStringFilter,
    category: optionalStringFilter,
    date: z.preprocess(
      emptyToUndefined,
      z.enum(['all', 'weekend', 'week', 'month']).default('all'),
    ),
    from: optionalDateFilter,
    to: optionalDateFilter,
    maxPrice: optionalNumberFilter,
    city: optionalStringFilter,
    area: optionalStringFilter,
    accessible: optionalBooleanFilter,
    sort: z.preprocess(
      emptyToUndefined,
      z
        .enum(['recommended', 'date', 'price-low', 'price-high'])
        .default('recommended'),
    ),
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(50).default(20),
  })
  .superRefine((data, ctx) => {
    if (data.from && data.to && data.from > data.to) {
      ctx.addIssue({
        code: 'custom',
        path: ['to'],
        message: '"to" date must be on or after "from" date',
      });
    }
  });

export type EventQueryDto = z.infer<typeof eventQuerySchema>;
