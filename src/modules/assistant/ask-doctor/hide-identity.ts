const HIDDEN = '[hidden]';

/**
 * The doctor must never learn who asks (ENG-2). Patients sometimes write their name,
 * email or phone number in the question, so we hide them in the doctor's copy.
 */
export function hideIdentity(text: string, patientName: string): string {
  const names = patientName
    .split(/\s+/)
    .filter((name) => name.length > 2)
    .map((name) => name.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&')); // plain text

  let safe = text
    .replace(/\S+@\S+/g, HIDDEN)
    .replace(/\+?[\d٠-٩]([ -]?[\d٠-٩]){9,}/g, HIDDEN); // 10 digits or more
  if (names.length > 0) {
    const anyName = `(?<![\\p{L}\\p{N}])(${names.join('|')})(?![\\p{L}\\p{N}])`;
    safe = safe.replace(new RegExp(anyName, 'giu'), HIDDEN);
  }
  return safe;
}
