import { z } from 'zod';
import { emptyToUndefined } from '../../common/dto/pagination.dto.js';
import { normalizedUuidSchema } from '../../common/dto/uuid.dto.js';

export const holdQuerySchema = z.object({
  eventId: z.preprocess(
    emptyToUndefined,
    normalizedUuidSchema('Invalid event ID').optional(),
  ),
});

export type HoldQueryDto = z.infer<typeof holdQuerySchema>;
