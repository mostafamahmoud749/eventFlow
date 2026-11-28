import { z } from 'zod';
import { createVenueSchema } from './create-venue.dto.js';

export const updateVenueSchema = createVenueSchema
  .extend({
    country: z
      .string()
      .trim()
      .min(2, 'Country must be at least 2 characters')
      .max(60, 'Country must be at most 60 characters'),
    area: createVenueSchema.shape.area.nullable(),
    street: createVenueSchema.shape.street.nullable(),
    capacity: createVenueSchema.shape.capacity.nullable(),
  })
  .partial()
  .refine((data) => Object.keys(data).length > 0, {
    message: 'At least one field must be provided to update a venue',
  });

export type UpdateVenueDto = z.infer<typeof updateVenueSchema>;
