import z from 'zod';

export const idOrSlugSchema = z.union([
  z.uuid(),
  z
    .string()
    .trim()
    .toLowerCase()
    .min(1)
    .max(150)
    .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'Must be a valid UUID or slug'),
]);
