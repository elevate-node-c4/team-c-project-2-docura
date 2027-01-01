import {
  cairoDay,
  cairoMidnight,
  cairoPeriod,
  offsetDay,
  cairoDateAndTime,
} from './cairo-time';

// Egypt is UTC+2 in winter and UTC+3 in summer.

describe('cairoDay', () => {
  it('uses the date in Egypt, not in UTC', () => {
    // 21:59 UTC is 23:59 in Cairo, and one minute later it is the next day.
    expect(cairoDay(new Date('2026-12-20T21:59:00Z'))).toBe('2026-12-20');
    expect(cairoDay(new Date('2026-12-20T22:00:00Z'))).toBe('2026-12-21');
    // In summer the day changes one hour earlier.
    expect(cairoDay(new Date('2026-07-01T21:00:00Z'))).toBe('2026-07-02');
  });
});

describe('offsetDay', () => {
  it('moves over the end of a month, a year and a leap February', () => {
    expect(offsetDay('2026-12-31', 1)).toBe('2027-01-01');
    expect(offsetDay('2027-01-01', -1)).toBe('2026-12-31');
    expect(offsetDay('2027-02-28', 1)).toBe('2027-03-01');
    expect(offsetDay('2028-02-28', 1)).toBe('2028-02-29');
    expect(offsetDay('2026-12-20', 0)).toBe('2026-12-20');
  });
});

describe('cairoMidnight', () => {
  const midnight = (day: string) => cairoMidnight(day).toISOString();

  it('finds the start of the day in winter and in summer', () => {
    expect(midnight('2026-12-20')).toBe('2026-12-19T22:00:00.000Z');
    expect(midnight('2026-07-01')).toBe('2026-06-30T21:00:00.000Z');
  });

  it('works on the days when the clocks change', () => {
    // 24 April 2026: the clocks jump from 00:00 to 01:00, so the day starts at 01:00.
    expect(midnight('2026-04-24')).toBe('2026-04-23T22:00:00.000Z');
    // 30 October 2026: the clocks went back one hour just before midnight.
    expect(midnight('2026-10-30')).toBe('2026-10-29T22:00:00.000Z');
  });
});

describe('cairoPeriod', () => {
  it.each([
    ['00:00', 'morning'],
    ['11:59', 'morning'],
    ['12:00', 'afternoon'],
    ['17:59', 'afternoon'],
    ['18:00', 'night'],
    ['23:59', 'night'],
  ])('%s is %s', (time, period) => {
    expect(cairoPeriod(new Date(`2026-12-20T${time}:00+02:00`))).toBe(period);
  });
});

describe('cairoDateAndTime', () => {
  it.each([
    ['2024-07-30T12:00:00Z', 'Tuesday, July 30 at 3:00 PM'], // summer time
    ['2026-12-20T22:05:00Z', 'Monday, December 21 at 12:05 AM'], // the next day in Cairo
    ['2026-12-20T10:00:00Z', 'Sunday, December 20 at 12:00 PM'],
  ])('%s is %s', (time, text) => {
    expect(cairoDateAndTime(new Date(time))).toBe(text);
  });
});
