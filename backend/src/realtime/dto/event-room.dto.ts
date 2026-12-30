import { z } from 'zod';
import { normalizedUuidSchema } from '../../common/dto/uuid.dto.js';

export const eventRoomSchema = z.object({
  eventId: normalizedUuidSchema('Invalid event ID'),
});

export type EventRoomDto = z.infer<typeof eventRoomSchema>;
