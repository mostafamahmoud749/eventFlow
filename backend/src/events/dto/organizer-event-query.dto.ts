import { z } from 'zod';

const emptyToUndefined = (value: unknown) =>
  value === '' || value === undefined ? undefined : value;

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
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});

export type OrganizerEventQueryDto = z.infer<typeof organizerEventQuerySchema>;
