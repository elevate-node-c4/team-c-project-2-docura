import { reminderTime } from './reminders.service';

describe('reminderTime', () => {
  const now = new Date('2026-12-20T10:00:00Z');
  const remindAt = (startsAt: string) =>
    reminderTime(new Date(startsAt), now)?.toISOString();

  it('is 24 hours before the appointment', () => {
    expect(remindAt('2026-12-25T09:00:00Z')).toBe('2026-12-24T09:00:00.000Z');
  });

  it('is 2 hours before when the appointment is in less than 24 hours', () => {
    expect(remindAt('2026-12-21T10:00:00Z')).toBe('2026-12-21T08:00:00.000Z');
    expect(remindAt('2026-12-20T15:00:00Z')).toBe('2026-12-20T13:00:00.000Z');
  });

  it('is never in the past: no reminder in the last 2 hours', () => {
    expect(remindAt('2026-12-20T12:00:00Z')).toBeUndefined();
    expect(remindAt('2026-12-20T10:30:00Z')).toBeUndefined();
  });
});
