import { describe, expect, it } from 'vitest';
import { validateEnv } from './env.schema.js';

const BASE_ENV: Record<string, unknown> = {
  DATABASE_URL: 'postgresql://user:pass@localhost:5432/eventflow',
  JWT_SECRET: 'replace-with-a-random-string-at-least-32-chars-long',
};

describe('validateEnv', () => {
  it('allows omitted or blank Stripe keys outside production', () => {
    const omitted = validateEnv({ ...BASE_ENV, NODE_ENV: 'development' });
    expect(omitted.STRIPE_SECRET_KEY).toBeUndefined();
    expect(omitted.STRIPE_WEBHOOK_SECRET).toBeUndefined();

    const blank = validateEnv({
      ...BASE_ENV,
      NODE_ENV: 'test',
      STRIPE_SECRET_KEY: '   ',
      STRIPE_WEBHOOK_SECRET: '',
    });
    expect(blank.STRIPE_SECRET_KEY).toBeUndefined();
    expect(blank.STRIPE_WEBHOOK_SECRET).toBeUndefined();
  });

  it('accepts valid Stripe test/live secret and webhook signing keys', () => {
    const parsed = validateEnv({
      ...BASE_ENV,
      NODE_ENV: 'production',
      STRIPE_SECRET_KEY: 'sk_test_1234567890',
      STRIPE_WEBHOOK_SECRET: 'whsec_1234567890',
      TICKET_SIGNING_SECRET:
        'ticket-signing-secret-at-least-32-characters-long',
    });

    expect(parsed.STRIPE_SECRET_KEY).toBe('sk_test_1234567890');
    expect(parsed.STRIPE_WEBHOOK_SECRET).toBe('whsec_1234567890');
  });

  it('rejects misconfigured Stripe key prefixes', () => {
    expect(() =>
      validateEnv({
        ...BASE_ENV,
        STRIPE_SECRET_KEY: 'pk_test_wrong_key_type',
      }),
    ).toThrow(/STRIPE_SECRET_KEY/);

    expect(() =>
      validateEnv({
        ...BASE_ENV,
        STRIPE_WEBHOOK_SECRET: 'invalid_secret',
      }),
    ).toThrow(/STRIPE_WEBHOOK_SECRET/);
  });

  it('requires both Stripe keys in production', () => {
    expect(() =>
      validateEnv({
        ...BASE_ENV,
        NODE_ENV: 'production',
      }),
    ).toThrow(/STRIPE_SECRET_KEY is required in production/);

    expect(() =>
      validateEnv({
        ...BASE_ENV,
        NODE_ENV: 'production',
        STRIPE_SECRET_KEY: 'sk_live_1234567890',
      }),
    ).toThrow(/STRIPE_WEBHOOK_SECRET is required in production/);
  });

  describe('SWAGGER_ENABLED', () => {
    it('defaults to true outside production and false in production', () => {
      expect(
        validateEnv({ ...BASE_ENV, NODE_ENV: 'development' }).SWAGGER_ENABLED,
      ).toBe(true);
      expect(
        validateEnv({ ...BASE_ENV, NODE_ENV: 'test' }).SWAGGER_ENABLED,
      ).toBe(true);
      expect(
        validateEnv({
          ...BASE_ENV,
          NODE_ENV: 'development',
          SWAGGER_ENABLED: '   ',
        }).SWAGGER_ENABLED,
      ).toBe(true);

      expect(
        validateEnv({
          ...BASE_ENV,
          NODE_ENV: 'production',
          STRIPE_SECRET_KEY: 'sk_live_1234567890',
          STRIPE_WEBHOOK_SECRET: 'whsec_1234567890',
          TICKET_SIGNING_SECRET:
            'ticket-signing-secret-at-least-32-characters-long',
        }).SWAGGER_ENABLED,
      ).toBe(false);
    });

    it('parses string and boolean values cleanly without treating "false" as true', () => {
      expect(
        validateEnv({
          ...BASE_ENV,
          NODE_ENV: 'development',
          SWAGGER_ENABLED: 'false',
        }).SWAGGER_ENABLED,
      ).toBe(false);

      expect(
        validateEnv({
          ...BASE_ENV,
          NODE_ENV: 'development',
          SWAGGER_ENABLED: ' FALSE ',
        }).SWAGGER_ENABLED,
      ).toBe(false);

      expect(
        validateEnv({
          ...BASE_ENV,
          NODE_ENV: 'development',
          SWAGGER_ENABLED: '0',
        }).SWAGGER_ENABLED,
      ).toBe(false);

      expect(
        validateEnv({
          ...BASE_ENV,
          NODE_ENV: 'development',
          SWAGGER_ENABLED: false,
        }).SWAGGER_ENABLED,
      ).toBe(false);

      expect(
        validateEnv({
          ...BASE_ENV,
          NODE_ENV: 'production',
          STRIPE_SECRET_KEY: 'sk_live_1234567890',
          STRIPE_WEBHOOK_SECRET: 'whsec_1234567890',
          TICKET_SIGNING_SECRET:
            'ticket-signing-secret-at-least-32-characters-long',
          SWAGGER_ENABLED: 'true',
        }).SWAGGER_ENABLED,
      ).toBe(true);

      expect(
        validateEnv({
          ...BASE_ENV,
          NODE_ENV: 'production',
          STRIPE_SECRET_KEY: 'sk_live_1234567890',
          STRIPE_WEBHOOK_SECRET: 'whsec_1234567890',
          TICKET_SIGNING_SECRET:
            'ticket-signing-secret-at-least-32-characters-long',
          SWAGGER_ENABLED: '1',
        }).SWAGGER_ENABLED,
      ).toBe(true);
    });

    it('rejects non-boolean string values', () => {
      expect(() =>
        validateEnv({
          ...BASE_ENV,
          SWAGGER_ENABLED: 'yes',
        }),
      ).toThrow(/SWAGGER_ENABLED/);

      expect(() =>
        validateEnv({
          ...BASE_ENV,
          SWAGGER_ENABLED: '2',
        }),
      ).toThrow(/SWAGGER_ENABLED/);
    });
  });

  describe('REDIS_URL', () => {
    it('allows omitted or blank REDIS_URL and preserves REDIS_HOST/REDIS_PORT defaults', () => {
      const omitted = validateEnv({ ...BASE_ENV });
      expect(omitted.REDIS_URL).toBeUndefined();
      expect(omitted.REDIS_HOST).toBe('localhost');
      expect(omitted.REDIS_PORT).toBe(6379);

      const blank = validateEnv({ ...BASE_ENV, REDIS_URL: '   ' });
      expect(blank.REDIS_URL).toBeUndefined();
    });

    it('accepts valid redis:// and rediss:// URLs and trims surrounding whitespace', () => {
      const plain = validateEnv({
        ...BASE_ENV,
        REDIS_URL: '  redis://default:secret@redis.example.com:12345  ',
      });
      expect(plain.REDIS_URL).toBe(
        'redis://default:secret@redis.example.com:12345',
      );

      const tls = validateEnv({
        ...BASE_ENV,
        REDIS_URL: 'rediss://default:secret@redis.example.com:6380/0?family=0',
      });
      expect(tls.REDIS_URL).toBe(
        'rediss://default:secret@redis.example.com:6380/0?family=0',
      );
    });

    it('rejects malformed or non-redis REDIS_URL values', () => {
      expect(() =>
        validateEnv({
          ...BASE_ENV,
          REDIS_URL: 'https://redis.example.com:6379',
        }),
      ).toThrow(/REDIS_URL/);

      expect(() =>
        validateEnv({
          ...BASE_ENV,
          REDIS_URL: 'redis://localhost:6379/invalid',
        }),
      ).toThrow(/REDIS_URL/);
    });
  });

  describe('HOLD_SWEEP_INTERVAL_SECONDS', () => {
    it('defaults to 60 and accepts positive integers', () => {
      expect(validateEnv({ ...BASE_ENV }).HOLD_SWEEP_INTERVAL_SECONDS).toBe(60);
      expect(
        validateEnv({ ...BASE_ENV, HOLD_SWEEP_INTERVAL_SECONDS: '3600' })
          .HOLD_SWEEP_INTERVAL_SECONDS,
      ).toBe(3600);
    });

    it('rejects non-positive or non-integer values', () => {
      expect(() =>
        validateEnv({ ...BASE_ENV, HOLD_SWEEP_INTERVAL_SECONDS: '0' }),
      ).toThrow(/HOLD_SWEEP_INTERVAL_SECONDS/);

      expect(() =>
        validateEnv({ ...BASE_ENV, HOLD_SWEEP_INTERVAL_SECONDS: '-10' }),
      ).toThrow(/HOLD_SWEEP_INTERVAL_SECONDS/);

      expect(() =>
        validateEnv({ ...BASE_ENV, HOLD_SWEEP_INTERVAL_SECONDS: '1.5' }),
      ).toThrow(/HOLD_SWEEP_INTERVAL_SECONDS/);
    });
  });

  describe('TICKET_SIGNING_SECRET', () => {
    it('derives a deterministic fallback distinct from JWT_SECRET outside production', () => {
      const omitted = validateEnv({ ...BASE_ENV, NODE_ENV: 'development' });
      const blank = validateEnv({
        ...BASE_ENV,
        NODE_ENV: 'test',
        TICKET_SIGNING_SECRET: '   ',
      });

      expect(omitted.TICKET_SIGNING_SECRET).toMatch(/^[0-9a-f]{64}$/);
      expect(omitted.TICKET_SIGNING_SECRET).not.toBe(BASE_ENV.JWT_SECRET);
      expect(blank.TICKET_SIGNING_SECRET).toBe(omitted.TICKET_SIGNING_SECRET);
    });

    it('trims and preserves explicit secrets of at least 32 characters', () => {
      const secret = 'ticket-signing-secret-at-least-32-characters-long';

      const dev = validateEnv({
        ...BASE_ENV,
        NODE_ENV: 'development',
        TICKET_SIGNING_SECRET: `  ${secret}  `,
      });
      expect(dev.TICKET_SIGNING_SECRET).toBe(secret);

      const prod = validateEnv({
        ...BASE_ENV,
        NODE_ENV: 'production',
        STRIPE_SECRET_KEY: 'sk_live_1234567890',
        STRIPE_WEBHOOK_SECRET: 'whsec_1234567890',
        TICKET_SIGNING_SECRET: `  ${secret}  `,
      });
      expect(prod.TICKET_SIGNING_SECRET).toBe(secret);
    });

    it('rejects non-empty secrets shorter than 32 characters after trimming', () => {
      expect(() =>
        validateEnv({
          ...BASE_ENV,
          TICKET_SIGNING_SECRET: 'too-short',
        }),
      ).toThrow(/TICKET_SIGNING_SECRET/);

      expect(() =>
        validateEnv({
          ...BASE_ENV,
          TICKET_SIGNING_SECRET: `   ${'a'.repeat(31)}   `,
        }),
      ).toThrow(/TICKET_SIGNING_SECRET/);
    });

    it('requires TICKET_SIGNING_SECRET in production', () => {
      expect(() =>
        validateEnv({
          ...BASE_ENV,
          NODE_ENV: 'production',
          STRIPE_SECRET_KEY: 'sk_live_1234567890',
          STRIPE_WEBHOOK_SECRET: 'whsec_1234567890',
        }),
      ).toThrow(/TICKET_SIGNING_SECRET is required in production/);

      expect(() =>
        validateEnv({
          ...BASE_ENV,
          NODE_ENV: 'production',
          STRIPE_SECRET_KEY: 'sk_live_1234567890',
          STRIPE_WEBHOOK_SECRET: 'whsec_1234567890',
          TICKET_SIGNING_SECRET: '   ',
        }),
      ).toThrow(/TICKET_SIGNING_SECRET is required in production/);
    });
  });
});
