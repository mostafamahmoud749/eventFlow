import { z } from 'zod';

export const idempotencyKeySchema = z
  .string({ error: 'Idempotency-Key header is required' })
  .trim()
  .min(1, 'Idempotency-Key header is required')
  .pipe(
    z
      .string()
      .max(255, 'Idempotency-Key must be at most 255 characters')
      .regex(
        /^[A-Za-z0-9._:-]+$/,
        'Idempotency-Key may only contain letters, numbers, dots, underscores, colons, and hyphens',
      ),
  );

export type IdempotencyKeyDto = z.infer<typeof idempotencyKeySchema>;
