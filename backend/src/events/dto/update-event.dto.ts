import { z } from 'zod';
import { eventFieldSchemas } from './create-event.dto.js';

export const updateEventSchema = z
  .object({
    title: eventFieldSchemas.title,
    description: eventFieldSchemas.description.nullable(),
    coverImageUrl: eventFieldSchemas.coverImageUrl.nullable(),
    doorsAt: eventFieldSchemas.doorsAt.nullable(),
    startsAt: eventFieldSchemas.startsAt,
    endsAt: eventFieldSchemas.endsAt.nullable(),
    rows: eventFieldSchemas.rows,
    columns: eventFieldSchemas.columns,
    price: eventFieldSchemas.price,
    vipPrice: eventFieldSchemas.vipPrice,
    accessible: eventFieldSchemas.accessible,
    categoryId: eventFieldSchemas.categoryId.nullable(),
    venueId: eventFieldSchemas.venueId.nullable(),
  })
  .partial()
  .superRefine((data, ctx) => {
    if (Object.keys(data).length === 0) {
      ctx.addIssue({
        code: 'custom',
        message: 'At least one field must be provided to update an event',
      });
      return;
    }

    if (data.doorsAt && data.startsAt && data.doorsAt > data.startsAt) {
      ctx.addIssue({
        code: 'custom',
        path: ['doorsAt'],
        message: 'Doors open time must be on or before the event start time',
      });
    }

    if (data.endsAt && data.startsAt && data.endsAt <= data.startsAt) {
      ctx.addIssue({
        code: 'custom',
        path: ['endsAt'],
        message: 'End time must be after the event start time',
      });
    }

    if (
      data.vipPrice !== undefined &&
      data.price !== undefined &&
      data.vipPrice < data.price
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['vipPrice'],
        message: 'VIP price must be greater than or equal to Standard price',
      });
    }
  });

export type UpdateEventDto = z.infer<typeof updateEventSchema>;
