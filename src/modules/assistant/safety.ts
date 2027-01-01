// Emergency protocol v1. Run before quotas, remote calls and normal routing.
// Keep the rules and bilingual regression cases together when reviewing changes.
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
const emergencyRules = [
  /chest.{0,25}(pain|hurt|tight|pressur|crush)|(?:pain|pressure|tight).{0,25}chest|(?:وجع|الم|ضغط|ثقل).{0,20}صدر|صدر.{0,16}(وجع|الم|بيوجع|ضاغط)/,
  /(?:can.?t|can not|cannot|hard|trouble|difficult|struggl|unable|short|stopped).{0,24}breath|breath.{0,16}(difficult|hard|short)|breathless|gasping|choking|ضيق.{0,10}نفس|صعوب.{0,12}تنفس|مش (?:قادر|عارف).{0,14}(تنفس|اخد نفس)|اختناق|مخنوق|نهجان شديد/,
  /stroke|slurr|face.{0,15}droop|one.side.{0,16}(weak|numb)|(?:weak|numb).{0,22}(one side|left|right)|sudden.{0,20}(weak|numb|confus|speech)|جلطه|سكته|تلعثم|اعوجاج|تقل.{0,8}لسان|فج[ااه].{0,18}(ضعف|تنميل|كلام)|شلل نصفي/,
  /bleed.{0,18}(heavy|heavily|severe|stop|lot|uncontrol)|(?:heavy|severe|uncontrol|massive).{0,15}bleed|نزيف.{0,15}(شديد|غزير|مش بيقف|حاد)|بنزف كتير|unconscious|فاقد الوعي/,
  /suicid|kill myself|end my life|want to die|harm myself|انتح|ايذاء نفسي|اقتل نفسي|انهي حياتي|مش عايز[ه]? اعيش|عايز[ه]? اموت|اؤذي نفسي/,
  /(?:pregnan|حامل|الحمل|جنين).{0,60}(?:bleed|severe|no movement|not moving|نزيف|بنزف|دم|شديد|مش بيتحرك|توقف)|(?:bleed|severe pain|نزيف|الم شديد).{0,45}(?:pregnan|حامل|الحمل)/,
  /(?:infant|newborn|baby|months? old|رضيع|مولود|شهور|شهرين|حديث الولاده).{0,50}(fever|high temp|temperature|حرار|سخن|حمي|حمى)|(?:fever|حرار|حمى).{0,45}(infant|newborn|baby|month|رضيع|مولود|شهور|شهرين)/,
];
export function urgent(text: string, prior: string[] = []) {
  const current = normalize(text);
  if (emergencyRules.some((rule) => rule.test(current))) return true;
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
