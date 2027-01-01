import { createHash } from 'node:crypto';
import { z } from 'zod';
import { parseRedisUrl } from './redis-config.js';

const optionalRedisUrl = () =>
  z
    .string()
    .trim()
    .optional()
    .transform((val) => (val === '' ? undefined : val))
    .superRefine((val, ctx) => {
      if (val === undefined) return;
      try {
        parseRedisUrl(val);
      } catch (error) {
        ctx.addIssue({
          code: 'custom',
          message: error instanceof Error ? error.message : 'Invalid REDIS_URL',
        });
      }
    });

const optionalStripeEnv = (pattern: RegExp, message: string) =>
  z
    .string()
    .trim()
    .optional()
    .transform((val) => (val === '' ? undefined : val))
    .pipe(z.string().regex(pattern, message).optional());

const optionalTicketSigningSecret = () =>
  z
    .string()
    .trim()
    .optional()
    .transform((val) => (val === '' ? undefined : val))
    .pipe(
      z
        .string()
        .min(32, 'TICKET_SIGNING_SECRET must be at least 32 characters')
        .optional(),
    );

const optionalEnvBoolean = (name: string) =>
  z.preprocess(
    (val) => {
      if (val === undefined) return undefined;
      if (typeof val === 'boolean') return val;
      if (typeof val === 'string') {
        const normalized = val.trim().toLowerCase();
        if (normalized === '') return undefined;
        if (normalized === 'true' || normalized === '1') return true;
        if (normalized === 'false' || normalized === '0') return false;
      }
      return val;
    },
    z
      .boolean({
        error: `${name} must be a boolean ("true" or "false")`,
      })
      .optional(),
  );

export const envSchema = z
  .object({
    NODE_ENV: z
      .enum(['development', 'production', 'test'])
      .default('development'),
    PORT: z.coerce.number().int().positive().default(3001),
    DATABASE_URL: z.string().min(1),
    CORS_ORIGIN: z.string().default('http://localhost:3000'),
    JWT_SECRET: z.string().min(32),
    TICKET_SIGNING_SECRET: optionalTicketSigningSecret(),
    JWT_EXPIRES_IN_SECONDS: z.coerce.number().int().positive().default(3600),
    REFRESH_TOKEN_EXPIRES_IN_SECONDS: z.coerce
      .number()
      .int()
      .positive()
      .default(604800),
    REDIS_URL: optionalRedisUrl(),
    REDIS_HOST: z.string().min(1).default('localhost'),
    REDIS_PORT: z.coerce.number().int().min(1).max(65535).default(6379),
    HOLD_TTL_SECONDS: z.coerce.number().int().positive().default(600),
    HOLD_SWEEP_INTERVAL_SECONDS: z.coerce.number().int().positive().default(60),
    STRIPE_SECRET_KEY: optionalStripeEnv(
      /^(sk|rk)_(test|live)_/,
      'STRIPE_SECRET_KEY must start with sk_test_, sk_live_, rk_test_, or rk_live_',
    ),
    STRIPE_WEBHOOK_SECRET: optionalStripeEnv(
      /^whsec_/,
      'STRIPE_WEBHOOK_SECRET must start with whsec_',
    ),
    SWAGGER_ENABLED: optionalEnvBoolean('SWAGGER_ENABLED'),
  })
  .superRefine((env, ctx) => {
    if (env.NODE_ENV === 'production') {
      if (!env.STRIPE_SECRET_KEY) {
        ctx.addIssue({
          code: 'custom',
          path: ['STRIPE_SECRET_KEY'],
          message: 'STRIPE_SECRET_KEY is required in production',
        });
      }
      if (!env.STRIPE_WEBHOOK_SECRET) {
        ctx.addIssue({
          code: 'custom',
          path: ['STRIPE_WEBHOOK_SECRET'],
          message: 'STRIPE_WEBHOOK_SECRET is required in production',
        });
      }
      if (!env.TICKET_SIGNING_SECRET) {
        ctx.addIssue({
          code: 'custom',
          path: ['TICKET_SIGNING_SECRET'],
          message: 'TICKET_SIGNING_SECRET is required in production',
        });
      }
    }
  })
  .transform((env) => ({
    ...env,
    TICKET_SIGNING_SECRET:
      env.TICKET_SIGNING_SECRET ??
      createHash('sha256')
        .update(`eventflow:ticket-signing-dev-fallback:${env.JWT_SECRET}`)
        .digest('hex'),
    SWAGGER_ENABLED: env.SWAGGER_ENABLED ?? env.NODE_ENV !== 'production',
  }));

export type Env = z.infer<typeof envSchema>;

export function validateEnv(config: Record<string, unknown>): Env {
  return envSchema.parse(config);
}
