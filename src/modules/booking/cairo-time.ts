export const CAIRO = 'Africa/Cairo';

const DAY_MS = 86_400_000;
const cairoDateFormat = new Intl.DateTimeFormat('en-CA', {
  timeZone: CAIRO,
  calendar: 'iso8601',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});
const cairoHourFormat = new Intl.DateTimeFormat('en-GB', {
  timeZone: CAIRO,
  hour: '2-digit',
  hourCycle: 'h23',
});

export function cairoDay(time: Date): string {
  const parts = cairoDateFormat.formatToParts(time);
  const part = (type: string) =>
    parts.find((element) => element.type === type)?.value;
  return `${part('year')}-${part('month')}-${part('day')}`;
}

export function offsetDay(day: string, offset: number): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + offset * DAY_MS)
    .toISOString()
    .slice(0, 10);
}

export function cairoMidnight(day: string): Date {
  const utcMidnight = Date.parse(`${day}T00:00:00Z`);
  let before = utcMidnight - DAY_MS;
  let after = utcMidnight + DAY_MS;
  // Find the first instant in the local day, even when midnight is skipped by DST.
  while (after - before > 1) {
    const candidate = Math.floor((before + after) / 2);
    if (cairoDay(new Date(candidate)) < day) before = candidate;
    else after = candidate;
  }
  return new Date(after);
}

const cairoDateText = new Intl.DateTimeFormat('en-US', {
  timeZone: CAIRO,
  weekday: 'long',
  month: 'long',
  day: 'numeric',
});
const cairoClockText = new Intl.DateTimeFormat('en-US', {
  timeZone: CAIRO,
  hour: 'numeric',
  minute: '2-digit',
});

/** For example "Tuesday, July 30 at 3:00 PM", as on the Done screen. */
export function cairoDateAndTime(time: Date): string {
  // Intl puts a special narrow space before AM and PM. Make it a normal one.
  const clock = cairoClockText.format(time).replace(/\s/g, ' ');
  return `${cairoDateText.format(time)} at ${clock}`;
}

export function cairoPeriod(time: Date): 'morning' | 'afternoon' | 'night' {
  const hour = Number(cairoHourFormat.format(time));
  return hour < 12 ? 'morning' : hour < 18 ? 'afternoon' : 'night';
}
