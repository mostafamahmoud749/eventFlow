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
});
