import { formatExpiry, isExpired } from './card-expiry';

describe('isExpired', () => {
  const now = new Date('2026-12-20T10:00:00Z');

  it('lets a card work until the end of its expiry month', () => {
    expect(isExpired(12, 2026, now)).toBe(false);
    expect(isExpired(1, 2027, now)).toBe(false);
    expect(isExpired(11, 2026, now)).toBe(true);
    expect(isExpired(12, 2025, now)).toBe(true);
  });

  it('uses the month in Egypt, not in UTC', () => {
    // 22:30 UTC on 30 November is already 1 December in Cairo (UTC+2).
    const lateNovember = new Date('2026-11-30T22:30:00Z');
    expect(isExpired(11, 2026, lateNovember)).toBe(true);
    // 21:30 UTC is still 30 November in Cairo.
    const stillNovember = new Date('2026-11-30T21:30:00Z');
    expect(isExpired(11, 2026, stillNovember)).toBe(false);
  });
});

describe('formatExpiry', () => {
  it('writes MM/YY like the card', () => {
    expect(formatExpiry(3, 2027)).toBe('03/27');
    expect(formatExpiry(12, 2030)).toBe('12/30');
    expect(formatExpiry(1, 2005)).toBe('01/05');
  });
});
