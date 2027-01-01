import { z } from 'zod';

export const checkInTicketSchema = z.object({
  qrCode: z
    .string({ error: 'QR code is required' })
    .trim()
    .min(1, 'QR code is required')
    .max(256, 'QR code must be at most 256 characters'),
});

export type CheckInTicketDto = z.infer<typeof checkInTicketSchema>;
