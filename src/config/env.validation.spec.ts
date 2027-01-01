import { Logger } from '@nestjs/common';
import { validateEnv } from './env.validation';

const valid = {
  DATABASE_URL: 'postgresql://docura:pw@localhost:5432/docura',
  REDIS_URL: 'redis://localhost:6379',
  JWT_ACCESS_SECRET: 'a'.repeat(40),
  JWT_ACCESS_TTL_SECONDS: '900',
  JWT_REFRESH_TTL_DAYS: '30',
  CODE_HASH_SECRET: 'b'.repeat(40),
  SMTP_HOST: 'smtp.example.com',
  SMTP_PORT: '465',
  SMTP_SECURE: 'true',
  SMTP_USER: '',
  SMTP_PASS: '',
  MAIL_FROM: 'DOCURA <no-reply@example.com>',
};

describe('validateEnv', () => {
  afterEach(() => jest.restoreAllMocks());

  it('accepts a complete environment and keeps the values as strings', () => {
    const env = validateEnv({ ...valid, UNRELATED: 'kept' });
    expect(env.JWT_ACCESS_TTL_SECONDS).toBe('900');
    expect(env.SMTP_SECURE).toBe('true');
    expect(env.UNRELATED).toBe('kept');
  });

  it('fails fast and names every missing or malformed variable', () => {
    const broken: Record<string, string | undefined> = {
      ...valid,
      DATABASE_URL: undefined,
      REDIS_URL: 'localhost:6379',
      JWT_ACCESS_TTL_SECONDS: '15m',
      SMTP_SECURE: 'yes',
    };
    expect(() => validateEnv(broken)).toThrow(
      /DATABASE_URL: is required[\s\S]*REDIS_URL: must start with redis:\/\/[\s\S]*JWT_ACCESS_TTL_SECONDS: must be a whole number[\s\S]*SMTP_SECURE: must be true or false/,
    );
  });

  it('never prints a secret value in the error', () => {
    const secret = 'super-secret-value-that-must-not-leak';
    try {
      validateEnv({ ...valid, JWT_ACCESS_SECRET: secret, SMTP_PORT: 'x' });
      throw new Error('expected validateEnv to throw');
    } catch (error) {
      expect((error as Error).message).toContain('SMTP_PORT');
      expect((error as Error).message).not.toContain(secret);
    }
  });

  it('only warns about a short secret outside production', () => {
    const warn = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
    expect(() =>
      validateEnv({ ...valid, CODE_HASH_SECRET: 'short' }),
    ).not.toThrow();
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('CODE_HASH_SECRET should be at least 32'),
    );
  });

  it('refuses a short secret in production', () => {
    expect(() =>
      validateEnv({
        ...valid,
        NODE_ENV: 'production',
        JWT_ACCESS_SECRET: 'short',
      }),
    ).toThrow(/JWT_ACCESS_SECRET should be at least 32/);
  });

  it('starts without a Stripe key, and accepts a test key', () => {
    expect(() => validateEnv(valid)).not.toThrow();
    expect(() =>
      validateEnv({ ...valid, STRIPE_SECRET_KEY: '' }),
    ).not.toThrow();
    const env = validateEnv({ ...valid, STRIPE_SECRET_KEY: 'sk_test_abc123' });
    expect(env.STRIPE_SECRET_KEY).toBe('sk_test_abc123');
  });

  it('refuses something that is not a Stripe secret key, without printing it', () => {
    expect(() =>
      validateEnv({ ...valid, STRIPE_SECRET_KEY: 'pk_test_publishable' }),
    ).toThrow(/STRIPE_SECRET_KEY: must be a Stripe secret key/);
    try {
      validateEnv({ ...valid, STRIPE_SECRET_KEY: 'pk_test_publishable' });
    } catch (error) {
      expect(String(error)).not.toContain('pk_test_publishable');
    }
  });

  it('the Stripe webhook secret is optional, but must look right', () => {
    const withSecret = (secret: string) => () =>
      validateEnv({ ...valid, STRIPE_WEBHOOK_SECRET: secret });
    expect(withSecret('')).not.toThrow();
    expect(withSecret('whsec_abc123')).not.toThrow();
    expect(withSecret('sk_test_abc123')).toThrow(/STRIPE_WEBHOOK_SECRET/);
  });

  it.each(['ADMIN_API_KEY', 'HEALTH_DATA_SECRET'])(
    '%s is optional, but can not be short',
    (name) => {
      const withKey = (key: string) => () =>
        validateEnv({ ...valid, [name]: key });
      expect(withKey('')).not.toThrow();
      expect(withKey('k'.repeat(32))).not.toThrow();
      expect(withKey('k'.repeat(31))).toThrow(name);
    },
  );

  it('refuses a live Stripe key outside production', () => {
    expect(() =>
      validateEnv({ ...valid, STRIPE_SECRET_KEY: 'sk_live_abc123' }),
    ).toThrow(/must be a test key/);
    expect(() =>
      validateEnv({
        ...valid,
        NODE_ENV: 'production',
        STRIPE_SECRET_KEY: 'sk_live_abc123',
      }),
    ).not.toThrow();
  });
});
