import { idempotencyKeySchema } from './idempotency-key.dto.js';
import { limitSchema, pageSchema } from './pagination.dto.js';
import { normalizedUuidSchema } from './uuid.dto.js';

describe('common DTO schemas', () => {
  describe('normalizedUuidSchema', () => {
    it('normalizes a valid UUID to lowercase', () => {
      const schema = normalizedUuidSchema();
      const input = '550E8400-E29B-41D4-A716-446655440000';

      expect(schema.parse(input)).toBe(input.toLowerCase());
    });

    it('rejects invalid UUIDs with the custom error message', () => {
      const schema = normalizedUuidSchema('Invalid hold ID');
      const result = schema.safeParse('not-a-uuid');

      expect(result.success).toBe(false);
      if (!result.success) {
        expect(result.error.issues[0]?.message).toBe('Invalid hold ID');
      }
    });
  });

  describe('idempotencyKeySchema', () => {
    it('trims and accepts valid keys with allowed characters', () => {
      expect(idempotencyKeySchema.parse('  hold:user_1.req-42  ')).toBe(
        'hold:user_1.req-42',
      );
    });

    it('rejects missing, blank, invalid-character, or overly long keys', () => {
      expect(idempotencyKeySchema.safeParse(undefined).success).toBe(false);
      expect(idempotencyKeySchema.safeParse('   ').success).toBe(false);
      expect(idempotencyKeySchema.safeParse('key with spaces').success).toBe(
        false,
      );
      expect(idempotencyKeySchema.safeParse('key/with/slash').success).toBe(
        false,
      );
      expect(idempotencyKeySchema.safeParse('a'.repeat(256)).success).toBe(
        false,
      );
    });
  });

  describe('pagination schemas', () => {
    it('defaults undefined or blank strings to page=1 and limit=20', () => {
      expect(pageSchema.parse(undefined)).toBe(1);
      expect(pageSchema.parse('   ')).toBe(1);
      expect(limitSchema.parse(undefined)).toBe(20);
      expect(limitSchema.parse('')).toBe(20);
    });

    it('coerces numeric query strings and enforces bounds', () => {
      expect(pageSchema.parse('5')).toBe(5);
      expect(limitSchema.parse('25')).toBe(25);

      expect(pageSchema.safeParse('0').success).toBe(false);
      expect(pageSchema.safeParse('1001').success).toBe(false);
      expect(limitSchema.safeParse('0').success).toBe(false);
      expect(limitSchema.safeParse('51').success).toBe(false);
      expect(limitSchema.safeParse('2.5').success).toBe(false);
    });
  });
});
