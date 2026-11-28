import { z } from 'zod';

export const createVenueSchema = z.object({
  name: z
    .string()
    .trim()
    .min(2, 'Venue name must be at least 2 characters')
    .max(100, 'Venue name must be at most 100 characters'),
  city: z
    .string()
    .trim()
    .min(2, 'City must be at least 2 characters')
    .max(60, 'City must be at most 60 characters'),
  area: z
    .string()
    .trim()
    .min(2, 'Area must be at least 2 characters')
    .max(60, 'Area must be at most 60 characters')
    .optional(),
  street: z
    .string()
    .trim()
    .min(2, 'Street must be at least 2 characters')
    .max(150, 'Street must be at most 150 characters')
    .optional(),
  country: z
    .string()
    .trim()
    .min(2, 'Country must be at least 2 characters')
    .max(60, 'Country must be at most 60 characters')
    .default('Egypt'),
  capacity: z
    .number()
    .int('Capacity must be a whole number')
    .positive('Capacity must be greater than 0')
    .max(200_000, 'Capacity must be at most 200,000')
    .optional(),
});

export type CreateVenueDto = z.infer<typeof createVenueSchema>;
