/**
 * Finds messages that can't wait (BR-42), in English and in Egyptian Arabic. Ask AI
 * (safety.ts) and Ask a Doctor use this same list, so add new words only here, together
 * with a test.
 *
 * When in doubt it says yes: a warning too many is better than one too few. It can't find
 * every emergency, so a doctor should review this list.
 */
const EMERGENCY_SIGNS = {
  chestPain: [
    /chest.{0,25}(pain|hurt|tight|pressure|crush|squeez)/,
    /(pain|hurt|tight|pressure|crush|squeez)\S* .{0,25}chest/,
    /weight on .{0,5}chest/,
    /having a heart attack/,
    / (ال|ب|و)?(الم|وجع|ضغط|تقل|ثقل) .{0,20}صدر/,
    /صدر\S* .{0,16}(الم|وجع|بيوجع|واجع|ضاغط)/,
  ],
  breathing: [
    /(cant|cannot|can not|not able|unable|hard|difficult|trouble|struggl|short|stopped)\S* .{0,24}((?<!bad )breath|breathing)/, // not "bad breath"
    /breath(ing)? .{0,16}(hard|difficult|problem|trouble|short)/,
    /not breathing|breathless|gasping|choking/,
    /ضيق .{0,10}(تنفس|نفس)|صعوبه .{0,20}تنفس/,
    /(مش|مو|لا) .{0,20}(تنفس|اخد نفس|اخذ نفس)/,
    /اختناق|بختنق|مخنوق|نهجان|نفسي (بيضيق|ضيق|مقطوع)/,
  ],
  stroke: [
    /(?<!history of )stroke(?! my)/,
    /(face|mouth) .{0,15}droop|droop\S* .{0,15}(face|mouth)/,
    /slurr(ed|ing)/,
    /(weak|numb|paraly)\S* .{0,22}(one side|left|right)/,
    /(one|left|right) sided? .{0,25}(weak|numb|paraly)/,
    /(half|face) .{0,15}numb|numb\S* .{0,15}face/,
    /sudden\S* .{0,20}(weak|numb|paraly|confus|speech|cant speak|cant talk|cant see)/,
    /(weak|numb|paraly)\S* .{0,15}sudden/,
    /جلطه|سكته|شلل|تلعثم|اعوجاج|كلامي تقيل|لساني تقيل|تقل .{0,8}لسان/,
    /(وش|وجه|بق|فم)\S* .{0,12}(مايل|معوج|اعوج|نازل)/,
    /فجاه .{0,20}(ضعف|تنميل|كلام|اتكلم|مش حاسس)|(ضعف|تنميل|مش حاسس) .{0,25}فجاه/,
  ],
  bleeding: [
    /(severe|heavy|heavily|massive|uncontrol|a lot of|lots of)\S* .{0,15}(bleed|blood(?! (test|pressure|sugar|work|type)))/,
    /bleed\S* .{0,20}(heavy|heavily|severe|badly|lot|stop(?!ped)|nonstop|uncontrol)/,
    /(bleed\S*|blood) .{0,15}(wont|not|doesnt|cant|cannot) .{0,8}stop/,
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
  // People mix both languages in one sentence, so these two have them together.
  pregnancy: [
    /(pregnan|حامل|الحمل|جنين).{0,60}(bleed|severe|no movement|not moving|stopped moving|نزيف|بنزف| دم |شديد|مش بيتحرك|توقف)/,
    /(bleed|severe pain|نزيف|بنزف|الم شديد).{0,60}(pregnan|حامل|الحمل)/,
  ],
  babyWithFever: [
    /(newborn|infant|baby|months? old|رضيع|مولود|شهور|شهرين|حديث الولاده).{0,50}(fever|high temp|temperature|حرار|سخن|حمي)/,
    /(fever|high temp|حرار|سخن|حمي).{0,50}(newborn|infant|baby|months? old|رضيع|مولود|شهور|شهرين|حديث الولاده)/,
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
    .replace(/[\u064b-\u065f\u0640\u200b-\u200f]/g, '') // short vowels, invisible characters
    .replace(/[أإآ]/g, 'ا')
    .replace(/ؤ/g, 'و')
    .replace(/ئ/g, 'ي')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
  return ` ${words} `;
}
