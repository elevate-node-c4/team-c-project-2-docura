import type { ExecutionContext } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { AdminKeyGuard } from './admin-key.guard';

const KEY = 'a-very-long-admin-key-for-this-test-only';

function open(savedKey: string | undefined, sentKey: string | undefined) {
  const config = { get: () => savedKey } as unknown as ConfigService;
  const context = {
    switchToHttp: () => ({ getRequest: () => ({ header: () => sentKey }) }),
  } as unknown as ExecutionContext;
  return new AdminKeyGuard(config).canActivate(context);
}

it('opens with the right key', () => {
  expect(open(KEY, KEY)).toBe(true);
});

it.each([undefined, '', 'wrong', `${KEY} `, KEY.slice(1)])(
  'stays closed for the key %p',
  (sent) => {
    expect(() => open(KEY, sent)).toThrow('The admin key is missing or wrong.');
  },
);

it.each([undefined, ''])('is closed for everyone when the key is %p', (key) => {
  expect(() => open(key, undefined)).toThrow('ADMIN_API_KEY is not set.');
  expect(() => open(key, '')).toThrow('ADMIN_API_KEY is not set.');
});
