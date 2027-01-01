/**
 * Settings for end-to-end tests. Import this BEFORE AppModule so the app reads these
 * values instead of the real ones in config/.env.dev.
 *
 * - The database is a separate one, `docura_test` (`docura_test_integration` for
 *   integration tests), on the same server as DATABASE_URL in
 *   config/.env.dev, so tests never touch your `docura` data.
 * - Secrets are throwaway test values; SMTP points nowhere (tests replace the mailer).
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseEnv } from 'node:util';

// Each suite type gets its own database so e2e and integration runs can't clash.
export const TEST_DATABASE_NAME =
  process.env.DOCURA_TEST_DATABASE_NAME ?? 'docura_test';

const ENV_FILE = join(__dirname, '..', '..', 'config', '.env.dev');

// Jest gives each test file its own process.env, so read the file directly.
const devUrl =
  process.env.DOCURA_TEST_DATABASE_URL ??
  (existsSync(ENV_FILE)
    ? parseEnv(readFileSync(ENV_FILE, 'utf8')).DATABASE_URL
    : undefined);
if (!devUrl) {
  throw new Error(
    `Set DOCURA_TEST_DATABASE_URL or configure DATABASE_URL in ${ENV_FILE}`,
  );
}

const withDatabase = (name: string): string => {
  const url = new URL(devUrl);
  url.pathname = `/${name}`;
  return url.toString();
};

export const testDatabaseUrl = withDatabase(TEST_DATABASE_NAME);
/** The built-in `postgres` database, used only to create and drop docura_test. */
export const adminDatabaseUrl = withDatabase('postgres');

Object.assign(process.env, {
  DATABASE_URL: testDatabaseUrl,
  REDIS_URL: 'redis://localhost:6379', // tests replace the Redis client with FakeRedis
  JWT_ACCESS_SECRET: 'test-only-access-secret-0123456789-abcdefghij',
  JWT_ACCESS_TTL_SECONDS: '900',
  JWT_REFRESH_TTL_DAYS: '30',
  CODE_HASH_SECRET: 'test-only-code-secret-0123456789-abcdefghijkl',
  ADMIN_API_KEY: 'test-only-admin-key-0123456789-abcdefghijklm',
  HEALTH_DATA_SECRET: 'test-only-health-secret-0123456789-abcdefghi',
  SMTP_HOST: 'localhost',
  SMTP_PORT: '1025',
  SMTP_SECURE: 'false',
  SMTP_USER: '',
  SMTP_PASS: '',
  MAIL_FROM: 'DOCURA <no-reply@docura.local>',
});
