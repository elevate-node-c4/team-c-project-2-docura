import { Logger } from '@nestjs/common';
import { z } from 'zod';

/**
 * Checks the environment once at startup (requirements §2.1 / §10.A.2): the app
 * refuses to boot on a missing or malformed variable instead of failing on the first
 * request that needs it. Values stay strings, exactly as the services read them today.
 *
 * Secrets shorter than 32 characters stop the app in production and only log a
 * warning elsewhere, so existing local .env files keep working.
 */

const MIN_SECRET_LENGTH = 32;

const required = (what: string) =>
  z
    .string({ error: `is required (${what})` })
    .trim()
    .min(1, {
      error: `is required (${what})`,
    });

const positiveInt = (what: string) =>
  required(what).regex(/^[1-9]\d*$/, {
    error: `must be a whole number (${what})`,
  });

const url = (protocols: string[], what: string) =>
  required(what).refine(
    (value) => protocols.some((p) => value.startsWith(`${p}://`)),
    {
      error: `must start with ${protocols.map((p) => `${p}://`).join(' or ')}`,
    },
  );

export const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).optional(),
  AI_HISTORY_SECRET: z.string().min(32).optional(),
  AI_MONTHLY_CALL_LIMIT: positiveInt('monthly AI call limit').optional(),
  PORT: positiveInt('HTTP port').optional(),

  DATABASE_URL: url(['postgres', 'postgresql'], 'PostgreSQL connection URL'),
  REDIS_URL: url(['redis', 'rediss'], 'Redis connection URL'),

  JWT_ACCESS_SECRET: required('secret that signs access tokens'),
  JWT_ACCESS_TTL_SECONDS: positiveInt('access token lifetime in seconds'),
  JWT_REFRESH_TTL_DAYS: positiveInt('refresh token lifetime in days'),
  CODE_HASH_SECRET: required('secret that hashes the 4-digit codes'),

  SMTP_HOST: required('mail server host'),
  SMTP_PORT: positiveInt('mail server port'),
  SMTP_SECURE: z.enum(['true', 'false'], { error: 'must be true or false' }),
  SMTP_USER: z.string().optional(),
  SMTP_PASS: z.string().optional(),
  MAIL_FROM: required('sender, e.g. "DOCURA <no-reply@example.com>"').refine(
    (value) => value.includes('@'),
    { error: 'must contain an email address' },
  ),

  // Optional: without it the app starts, and card requests answer 503.
  STRIPE_SECRET_KEY: z
    .union([
      z.literal(''),
      z.string().regex(/^sk_(test|live)_\w+$/, {
        error: 'must be a Stripe secret key (sk_test_... or sk_live_...)',
      }),
    ])
    .optional(),
  // Optional: only for the webhook. Payments also work without it (see BOOK-4).
  STRIPE_WEBHOOK_SECRET: z
    .union([
      z.literal(''),
      z.string().regex(/^whsec_\w+$/, {
        error: 'must be a Stripe webhook signing secret (whsec_...)',
      }),
    ])
    .optional(),
  // Optional: without it the app starts, and the admin endpoints answer 503.
  ADMIN_API_KEY: z
    .union([
      z.literal(''),
      z.string().min(32, { error: 'must have at least 32 characters' }),
    ])
    .optional(),
  // Optional: without it the app starts, and Ask a Doctor answers 503.
  HEALTH_DATA_SECRET: z
    .union([
      z.literal(''),
      z.string().min(32, { error: 'must have at least 32 characters' }),
    ])
    .optional(),
});

export type Env = z.infer<typeof envSchema>;

const SECRETS = ['JWT_ACCESS_SECRET', 'CODE_HASH_SECRET'] as const;

/** Passed to ConfigModule.forRoot({ validate }). Never prints a value, only key names. */
export function validateEnv(
  raw: Record<string, unknown>,
): Record<string, unknown> {
  const result = envSchema.safeParse(raw);
  if (!result.success) {
    const lines = result.error.issues.map(
      (issue) => `  - ${issue.path.join('.')}: ${issue.message}`,
    );
    throw new Error(
      `Invalid configuration (check config/.env.dev or the environment):\n${lines.join('\n')}`,
    );
  }

  const weak = SECRETS.filter(
    (key) => result.data[key].length < MIN_SECRET_LENGTH,
  );
  if (weak.length > 0) {
    const message =
      `${weak.join(' and ')} should be at least ${MIN_SECRET_LENGTH} random characters. ` +
      `Generate one with: node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"`;
    if (result.data.NODE_ENV === 'production') {
      throw new Error(`Invalid configuration: ${message}`);
    }
    new Logger('Config').warn(message);
  }

  // A live key charges real cards, so it only works in production.
  if (
    result.data.STRIPE_SECRET_KEY?.startsWith('sk_live_') &&
    result.data.NODE_ENV !== 'production'
  ) {
    throw new Error(
      'Invalid configuration: STRIPE_SECRET_KEY must be a test key (sk_test_...) outside production',
    );
  }

  // Keep every variable (including ones this schema doesn't list) as a string.
  return { ...raw, ...result.data };
}
