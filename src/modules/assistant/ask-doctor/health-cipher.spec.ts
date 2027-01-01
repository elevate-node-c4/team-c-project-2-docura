import type { ConfigService } from '@nestjs/config';
import { HealthCipher } from './health-cipher';

const withSecret = (secret: string | undefined) =>
  new HealthCipher({ get: () => secret } as unknown as ConfigService);

const cipher = withSecret('a-secret-for-this-test-only-0123456789');

it.each(['My knee hurts', 'عندي صداع 🤕', ''])('gives %p back', (text) => {
  expect(cipher.decrypt(cipher.encrypt(text))).toBe(text);
});

it('does not show the text, and never looks the same twice', () => {
  const first = cipher.encrypt('My knee hurts');
  const second = cipher.encrypt('My knee hurts');
  expect(Buffer.from(first, 'base64').toString('utf8')).not.toContain('knee');
  expect(first).not.toBe(second);
});

it('refuses a text that was changed', () => {
  const bytes = Buffer.from(cipher.encrypt('My knee hurts'), 'base64');
  bytes[bytes.length - 1] ^= 1;
  expect(() => cipher.decrypt(bytes.toString('base64'))).toThrow();
});

it('refuses another secret', () => {
  const other = withSecret('another-secret-for-this-test-0123456789');
  expect(() => other.decrypt(cipher.encrypt('My knee hurts'))).toThrow();
});

it.each([undefined, ''])('never saves without a secret (%p)', (secret) => {
  expect(() => withSecret(secret).encrypt('My knee hurts')).toThrow(
    'Ask a doctor is not available right now.',
  );
});
