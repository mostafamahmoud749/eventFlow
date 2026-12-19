import { z } from 'zod';

export const normalizedUuidSchema = (message = 'Invalid UUID') =>
  z.uuid(message).transform((value) => value.toLowerCase());
