/**
 * Finds questions that can't wait for a doctor's answer (ENG-2, BR-42), in English and in
 * Egyptian Arabic. When in doubt it says yes: a warning too many is better than one too
 * few. It can't find every emergency, so a doctor should review this list.
 */
const EMERGENCY_SIGNS = {
  chestPain: [
    /chest .{0,20}(pain|hurt|tight|pressure|crush|squeez)/,
    /(pain|hurt|tight|pressure|squeez)\S* .{0,20}chest/,
    /weight on .{0,5}chest/,
    /having a heart attack/,
    / (ال|ب|و)?(الم|وجع|ضغط|تقل|ثقل) .{0,15}صدر/,
    /صدر\S* .{0,12}(الم|وجع|بيوجع|واجع|ضاغط)/,
  ],
  breathing: [
    /(cant|cannot|can not|hard|difficult|difficulty|trouble|struggling|unable|short|shortness|not able) .{0,15}(?<!bad )breath/,
    /breathing .{0,10}(hard|difficult|problem|trouble)/,
    /not breathing|stopped breathing|breathless|gasping|choking/,
    /(ضيق|صعوبه) .{0,10}(تنفس|نفس)/,
    /(مش|مو|لا) .{0,12}(اتنفس|التنفس|اخد نفس|اخذ نفس)/,
    /اختناق|بختنق|مخنوق|نفسي (بيضيق|ضيق|مقطوع)/,
  ],
  stroke: [
    /having a stroke/,
    /(face|mouth) .{0,15}droop|droop\S* .{0,15}(face|mouth)/,
    /slurr(ed|ing)/,
    /(weak|numb|paraly)\S* .{0,25}(one|left|right) side/,
    /(one|left|right) side .{0,25}(weak|numb|paraly)/,
    /(half|face) .{0,15}numb|numb\S* .{0,15}face/,
    /sudden\S* .{0,20}(weak|numb|paraly|confus|cant speak|cant talk|cant see)/,
    /(weak|numb|paraly)\S* .{0,15}sudden/,
    /جلطه|سكته|شلل|تلعثم|كلامي تقيل|لساني تقيل/,
    /(وش|وجه|بق|فم)\S* .{0,12}(مايل|معوج|اعوج|نازل)/,
    /فجاه .{0,20}(ضعف|تنميل|مش حاسس)|(ضعف|تنميل|مش حاسس) .{0,25}فجاه/,
  ],
  bleeding: [
    /(severe|severely|heavy|heavily|massive|uncontrolled|a lot of|lots of) .{0,12}(bleed|blood(?! (test|pressure|sugar|work|type)))/,
    /(bleed|blood)\S* .{0,20}(heavy|heavily|severe|badly|a lot|wont stop|not stop|doesnt stop|nonstop)/,
    /(vomit|cough|throw)\S* .{0,10}blood/,
    /(نزيف|بنزف|بينزف|انزف) .{0,15}(شديد|حاد|غزير|كتير|كثير|جامد|بشده|مش بيقف|مش راضي|مستمر)/,
    /(برجع|بستفرغ|بكح|ترجيع|كحه) .{0,8}دم /,
  ],
  suicide: [
    /suicid|self harm|better off dead|want to die/,
    /(kill|killing|harm|harming|hurting) my ?self|want to hurt my ?self/,
    /end(ing)? my (own )?life|dont want to (live|be alive)/,
    /انتحار|انتحر|هنتحر|بنتحر/,
    /(اموت|اقتل|هقتل|اوذي|هاذي|ااذي|ايذاء) نفسي|انهي حياتي/,
    /(عايز|عايزه|عاوز|عاوزه|نفسي|اريد|اتمني) (ان )?اموت|مش (عايز|عايزه|عاوز|عاوزه) اعيش/,
  ],
  pregnancy: [
    /pregnan.{0,60}(bleed|severe pain|not moving|stopped moving)/,
    /(bleed|severe pain).{0,60}pregnan/,
    /(حامل|الحمل).{0,60}(نزيف|بنزف|الم شديد|مش بيتحرك)/,
    /(نزيف|بنزف|الم شديد).{0,60}(حامل|الحمل)/,
  ],
  babyWithFever: [
    /(newborn|infant|baby|months? old).{0,50}(fever|high temperature)/,
    /fever.{0,50}(newborn|infant|baby|months? old)/,
    /(رضيع|مولود|شهور|شهرين).{0,50}(حرار|سخن|حمي)/,
    /(حرار|سخن|حمي).{0,50}(رضيع|مولود|شهور|شهرين)/,
  ],
  poisoningOrUnconscious: [
    /overdose|too many (pills|tablets)|swallowed (poison|bleach)/,
    /unconscious|wont wake up/,
    /(فاقد|فقد)\S* .{0,5}وعي|جرعه (زايده|زياده)/,
  ],
};

const ALL_PATTERNS = Object.values(EMERGENCY_SIGNS).flat();

export function isEmergency(text: string): boolean {
  const words = normalize(text);
  return ALL_PATTERNS.some((pattern) => pattern.test(words));
}

/** "I CAN'T   breathe!" -> " i cant breathe ". Arabic letters get one spelling. */
function normalize(text: string): string {
  const words = text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/['’‘`]/g, '')
    .replace(/[\u064b-\u0652\u0640]/g, '') // short vowels, and the long line in a word
    .replace(/[أإآ]/g, 'ا')
    .replace(/ؤ/g, 'و')
    .replace(/ئ/g, 'ي')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
  return ` ${words} `;
}
