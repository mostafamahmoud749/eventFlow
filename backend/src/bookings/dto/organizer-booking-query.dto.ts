import { z } from 'zod';
import {
  emptyToUndefined,
  limitSchema,
  pageSchema,
} from '../../common/dto/pagination.dto.js';
import { normalizedUuidSchema } from '../../common/dto/uuid.dto.js';
import { bookingStatusSchema } from './booking-query.dto.js';

export const organizerBookingQuerySchema = z.object({
  eventId: z.preprocess(
    emptyToUndefined,
    normalizedUuidSchema('Invalid event ID').optional(),
  ),
  status: z.preprocess(emptyToUndefined, bookingStatusSchema.optional()),
  search: z
    .string()
    .trim()
    .max(100, 'Search query must be at most 100 characters')
    .transform((value) => (value.length > 0 ? value : undefined))
    .optional(),
  page: pageSchema,
  limit: limitSchema,
});

export type OrganizerBookingQueryDto = z.infer<
  typeof organizerBookingQuerySchema
>;
