import { z } from 'zod';

export const emptyToUndefined = (value: unknown): unknown => {
  if (value === undefined) return undefined;
  if (typeof value === 'string' && value.trim() === '') return undefined;
  return value;
};

export const pageSchema = z.preprocess(
  emptyToUndefined,
  z.coerce.number().int().min(1).max(1000).default(1),
);

export const limitSchema = z.preprocess(
  emptyToUndefined,
  z.coerce.number().int().min(1).max(50).default(20),
);
