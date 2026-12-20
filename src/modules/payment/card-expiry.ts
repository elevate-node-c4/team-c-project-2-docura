/** The year and month right now in Egypt. */
function cairoMonth(now: Date) {
  const parts = new Intl.DateTimeFormat('en', {
    timeZone: 'Africa/Cairo',
    year: 'numeric',
    month: 'numeric',
  }).formatToParts(now);
  const part = (type: string) =>
    Number(parts.find((item) => item.type === type)?.value);
  return { year: part('year'), month: part('month') };
}

/** A card works until the last day of its expiry month. */
export function isExpired(
  expiryMonth: number,
  expiryYear: number,
  now = new Date(),
): boolean {
  const today = cairoMonth(now);
  // Count months from year 0, so one comparison covers both year and month.
  return expiryYear * 12 + expiryMonth < today.year * 12 + today.month;
}

/** 3 and 2027 → "03/27", the way the card and the screen show it. */
export function formatExpiry(expiryMonth: number, expiryYear: number): string {
  const month = String(expiryMonth).padStart(2, '0');
  const year = String(expiryYear % 100).padStart(2, '0');
  return `${month}/${year}`;
}
