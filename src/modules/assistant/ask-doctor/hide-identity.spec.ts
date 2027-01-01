import { hideIdentity } from './hide-identity';

it.each([
  ['I am Sara Ali, my knee hurts', 'I am [hidden] [hidden], my knee hurts'],
  ['SARA has a headache', '[hidden] has a headache'],
  ['Write to sara@example.test please', 'Write to [hidden] please'],
  ['Call 01012345678 now', 'Call [hidden] now'],
  ['Call +20 101 234 5678 now', 'Call [hidden] now'],
  ['Call 010-1234-5678 now', 'Call [hidden] now'],
  ['اتصل على ٠١٠١٢٣٤٥٦٧٨', 'اتصل على [hidden]'],
])('%s -> %s', (text, expected) => {
  expect(hideIdentity(text, 'Sara Ali')).toBe(expected);
});

it('hides an Arabic name', () => {
  expect(hideIdentity('أنا سارة وعندي صداع', 'سارة علي')).toBe(
    'أنا [hidden] وعندي صداع',
  );
});

it.each([
  'Fever of 39.5 for 3 days, pressure 120/80',
  'I also take alimentary pills', // "Ali" inside another word
  'Normal text',
])('keeps: %s', (text) => {
  expect(hideIdentity(text, 'Sara Ali')).toBe(text);
});

it('works with a name that has special characters', () => {
  expect(hideIdentity("Dr. (O'Brien*) here", "Jo O'Brien*")).toBe(
    'Dr. ([hidden]) here',
  );
});
