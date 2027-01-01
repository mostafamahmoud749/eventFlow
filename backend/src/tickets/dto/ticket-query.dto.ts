import { z } from 'zod';
import {
  emptyToUndefined,
  limitSchema,
  pageSchema,
} from '../../common/dto/pagination.dto.js';

export const ticketStatusSchema = z.enum(['VALID', 'USED', 'CANCELLED']);

export const eventTicketsQuerySchema = z.object({
  status: z.preprocess(emptyToUndefined, ticketStatusSchema.optional()),
  search: z
    .string()
    .trim()
    .max(100, 'Search query must be at most 100 characters')
    .transform((value) => (value.length > 0 ? value : undefined))
    .optional(),
  page: pageSchema,
  limit: limitSchema,
});

export type TicketStatusDto = z.infer<typeof ticketStatusSchema>;
export type EventTicketsQueryDto = z.infer<typeof eventTicketsQuerySchema>;
