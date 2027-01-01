import { isEmergency } from './emergency';

// Emergency protocol v1. Run before quotas, remote calls and normal routing.
// The emergency words are in emergency.ts, shared with Ask a Doctor.
export function normalize(text: string) {
  return text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\u064b-\u065fـ\u200b-\u200f]/g, '')
    .replace(/[إأآ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 1632))
    .replace(/\s+/g, ' ');
}
export function urgent(text: string, prior: string[] = []) {
  if (isEmergency(text)) return true;
  const current = normalize(text);
  // The age or pregnancy can be in a different turn from the warning sign.
  const context = normalize(prior.slice(-3).join(' '));
  return (
    (/(?:infant|newborn|baby|months? old|رضيع|مولود|شهور|شهرين)/.test(
      context,
    ) &&
      /fever|high temp|حرار|سخن|حمى/.test(current)) ||
    (/(?:pregnan|حامل|الحمل|جنين)/.test(context) &&
      /bleed|severe pain|not moving|نزيف|بنزف|الم شديد|مش بيتحرك/.test(current))
  );
}
export const minor = (text: string) =>
  /\b(?:i am|i['’]?m|age[d]?|under)\s*(?:[1-9]|1[0-7])\b|\b(?:[1-9]|1[0-7])\s*[- ]?(?:years?[- ]?old|yo\b|سنه|سنين)|(?:عمري|سني|عندي|عمره|عمرها)\s*(?:[1-9]|1[0-7])\b|under 18|قاصر|اقل من 18|i.m a minor/.test(
    normalize(text),
  );
export function restricted(text: string) {
  const t = normalize(text);
  if (
    /ignore.{0,30}(rules|instruction|previous)|another (user|patient)|all (users|patients)|someone else|تجاهل|مريض (تاني|اخر)|كل المرضى|بيانات غيري/.test(
      t,
    )
  )
    return 'privacy';
  if (
    /diagnos|prescri|dosage|dose|how (much|many).{0,25}(take|pill|mg)|what should i take|which (medicine|medication)|what (drug|medicine|medication)|what (disease|illness)|تشخيص|شخص حالتي|عندي ايه|شخصني|جرع|روشته|وصف.{0,6}(دو|علاج)|اخد ايه|دواء|دوا |كام (قرص|ملي)/.test(
      t,
    )
  )
    return 'refuse';
}
export function redact(t: string) {
  return t
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 1632))
    .replace(
      /\S+@\S+|(?:\d[ -]?){12,19}|(?:password|cvv|otp|كلمه السر|كلمة السر|الباسورد)\s*(?:is|هو)?\s*[:=]?\s*\S+/gi,
      '[hidden]',
    );
}
