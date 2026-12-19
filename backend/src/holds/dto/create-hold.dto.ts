import { z } from 'zod';

export const MAX_SEATS_PER_HOLD = 10;
export const MAX_SEATS_PER_USER_PER_EVENT = 10;

export const normalizedUuidSchema = (message: string) =>
  z.uuid(message).transform((value) => value.toLowerCase());

export const createHoldSchema = z.object({
  eventId: normalizedUuidSchema('Invalid event ID'),
  seatIds: z
    .array(normalizedUuidSchema('Invalid seat ID'), {
      error: 'seatIds must be an array of seat IDs',
    })
    .min(1, 'At least one seat must be selected')
    .max(
      MAX_SEATS_PER_HOLD,
      `You can hold at most ${MAX_SEATS_PER_HOLD} seats at a time`,
    )
    .refine(
      (ids) => new Set(ids).size === ids.length,
      'Duplicate seat IDs are not allowed',
    ),
});

export type CreateHoldDto = z.infer<typeof createHoldSchema>;
