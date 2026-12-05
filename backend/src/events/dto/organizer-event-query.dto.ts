import { z } from 'zod';
import {
  emptyToUndefined,
  limitSchema,
  pageSchema,
} from '../../common/dto/pagination.dto.js';

export const organizerEventQuerySchema = z.object({
  status: z.preprocess(
    emptyToUndefined,
    z.enum(['DRAFT', 'PUBLISHED', 'CANCELLED']).optional(),
  ),
  search: z
    .string()
    .trim()
    .max(100, 'Search query must be at most 100 characters')
    .transform((value) => (value.length > 0 ? value : undefined))
    .optional(),
  page: pageSchema,
  limit: limitSchema,
});

export type OrganizerEventQueryDto = z.infer<typeof organizerEventQuerySchema>;
