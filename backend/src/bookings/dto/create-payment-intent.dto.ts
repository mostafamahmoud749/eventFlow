import { z } from 'zod';

export const createPaymentIntentSchema = z
  .object({
    attendeeName: z
      .string()
      .trim()
      .min(2, 'Name must be at least 2 characters')
      .max(100, 'Name must be at most 100 characters')
      .optional(),
    attendeeEmail: z
      .string()
      .trim()
      .toLowerCase()
      .pipe(z.email('Please enter a valid email address'))
      .optional(),
  })
  .default({});

export type CreatePaymentIntentDto = z.infer<typeof createPaymentIntentSchema>;
