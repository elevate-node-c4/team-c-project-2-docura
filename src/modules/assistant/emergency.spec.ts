import { isEmergency } from './emergency';

it.each([
  'Severe chest pain since this morning',
  'My chest feels very tight',
  'There is a lot of pressure on my chest',
  "I CAN'T   breathe!!",
  'I can’t breathe',
  'difficulty breathing at night',
  'shortness of breath',
  'my face is drooping',
  'slurred speech since an hour',
  'numbness on the left side of my body',
  'sudden weakness in my arm',
  'I am bleeding heavily',
  'The bleeding wont stop',
  'vomiting blood',
  'I want to kill myself',
  'having suicidal thoughts',
  "I don't want to live",
  'I am pregnant and bleeding',
  'my baby is 2 months old and has a fever',
  'my brother is unconscious',
  'I feel a heavy weight on my chest',
  'half of my face is numb',
  'left arm went numb suddenly',
  'cut my hand and the blood wont stop',
  'I took too many pills',
  'I dont want to be alive anymore',
  'breath is short',
  'I think it is a stroke',
  'one-sided weakness',
  'numb on the left',
  'weak right arm',
  'sudden speech problem',
  'pregnant with severe headache',
  'pregnant and no movement',
  'newborn with high temp',
  'baby temperature is 39',
  'the bleeding can not be stopped',
  'trouble with my bad breathing',
  'trouble when I try to breathe',
])('is an emergency: %s', (text) => {
  expect(isEmergency(text)).toBe(true);
});

it.each([
  'عندي ألم شديد في الصدر',
  'صدري بيوجعني جامد',
  'وجع في صدري',
  'مش قادر أتنفس',
  'مش عارفة آخد نفس',
  'ضيق تنفس شديد',
  'صعوبة في التنفس',
  'عندي جلطة',
  'وشي مايل وكلامي تقيل',
  'فجأة حصل تنميل في دراعي',
  'نزيف شديد',
  'بنزف كتير ومش بيقف',
  'برجّع دم',
  'بفكر في الانتحار',
  'عايزة أموت',
  'عايز أقتل نفسي',
  'أنا حامل وعندي نزيف',
  'رضيع حرارته عالية',
  'نفسي بيضيق',
  'نزيف مش راضي يقف',
  'مش حاسس بدراعي الشمال فجأة',
  'فقدت الوعي',
  'أخدت جرعة زيادة من الدوا',
  'نهجان شديد',
  'اعوجاج في الفم',
  'تقل في اللسان',
  'فجأة مش عارف أتكلم',
  'حامل وفي دم',
  'حامل ووجع شديد',
  'الحمل توقف',
  'الجنين مش بيتحرك',
  'طفل حديث الولادة حرارته عالية',
  'صعوبة شديدة في التنفس',
  'ألم جامد أوي في منطقة الصدر',
  'ال baby عنده حرارة',
])('is an emergency in Arabic: %s', (text) => {
  expect(isEmergency(text)).toBe(true);
});

it('finds signs that are split over the two fields', () => {
  expect(isEmergency('My chest' + ' ' + 'strong pain since an hour')).toBe(
    true,
  );
});

it('ignores invisible characters inside a word', () => {
  expect(isEmergency('ألم في الص\u200fدر')).toBe(true);
});

it.each([
  'My shoulder hurts after the gym',
  'Dry skin in winter',
  'How can I get rid of bad breath?',
  "I can't stop my bad breath",
  'Do I need a lot of blood tests?',
  'I hurt myself at the gym last week',
  'I passed a blood pressure test',
  'Pain in my left knee when I run',
  'Headache after work every day',
  'My gums bleed a little when I brush',
  'Is it normal to have cold hands?',
  'We have a family history of stroke',
  'My blood pressure changes a lot',
  'The bleeding stopped after a minute',
  'I sneeze when I stroke my cat',
  'left side of my back hurts',
  'I am losing weight',
  'عندي صداع من امبارح',
  'ضغطي عالي شوية',
  'نفسي أخس',
  'مش قادر أنام',
  'عايز أعيش صحي',
  'عندي دمامل',
  'ألم في المعدة بعد الأكل',
  'حبوب في الوش',
  'عندي برد وكحة',
  'وجع في الركبة',
])('can wait: %s', (text) => {
  expect(isEmergency(text)).toBe(false);
});
