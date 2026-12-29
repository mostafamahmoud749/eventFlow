import { z } from 'zod';
import {
  emptyToUndefined,
  limitSchema,
  pageSchema,
} from '../../common/dto/pagination.dto.js';

export const bookingStatusSchema = z.enum([
  'PENDING',
  'CONFIRMED',
  'CANCELLED',
  'EXPIRED',
]);

export const bookingTimeframeSchema = z.enum(['upcoming', 'past']);

export const bookingQuerySchema = z.object({
  status: z.preprocess(emptyToUndefined, bookingStatusSchema.optional()),
  timeframe: z.preprocess(emptyToUndefined, bookingTimeframeSchema.optional()),
  page: pageSchema,
  limit: limitSchema,
});

export type BookingQueryDto = z.infer<typeof bookingQuerySchema>;
