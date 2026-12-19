import { BadRequestException } from '@nestjs/common';
import { z } from 'zod';
import { ZodValidationPipe } from './zod-validation.pipe.js';

describe('ZodValidationPipe', () => {
  const schema = z.object({
    name: z.string().trim().min(2, 'Name is too short'),
    nested: z.object({
      count: z.coerce.number().int().positive('Count must be positive'),
    }),
  });

  const pipe = new ZodValidationPipe(schema);

  it('returns the parsed and transformed value when input is valid', () => {
    const result = pipe.transform({
      name: '  Event Flow  ',
      nested: { count: '3' },
    });

    expect(result).toEqual({
      name: 'Event Flow',
      nested: { count: 3 },
    });
  });

  it('throws BadRequestException with formatted field errors when input is invalid', () => {
    try {
      pipe.transform({
        name: 'A',
        nested: { count: 0 },
      });
      expect.unreachable('Expected ZodValidationPipe to throw');
    } catch (error) {
      expect(error).toBeInstanceOf(BadRequestException);
      expect((error as BadRequestException).getResponse()).toEqual({
        message: 'Validation failed',
        errors: [
          { path: 'name', message: 'Name is too short' },
          { path: 'nested.count', message: 'Count must be positive' },
        ],
      });
    }
  });
});
