import { z } from 'zod';

const optionalFilter = z
  .string()
  .trim()
  .max(100, 'Filter value must be at most 100 characters')
  .transform((value) => (value.length > 0 ? value : undefined))
  .optional();

export const venueQuerySchema = z.object({
  city: optionalFilter,
  area: optionalFilter,
  search: optionalFilter,
  page: z.coerce.number().int().min(1).default(1),
});

export type VenueQueryDto = z.infer<typeof venueQuerySchema>;
