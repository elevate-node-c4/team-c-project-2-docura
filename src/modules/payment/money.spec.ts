import { formatEgp } from './money';

it.each([
  [0, '0.00'],
  [5, '0.05'],
  [20000, '200.00'],
  [12345, '123.45'],
])('%i piasters is EGP %s', (piastres, text) => {
  expect(formatEgp(piastres)).toBe(text);
});
