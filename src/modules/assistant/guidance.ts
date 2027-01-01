import type { Plan } from './assistant-provider';
import {
  FREE_WINDOW_HOURS,
  REFUND_BUSINESS_DAYS,
} from '../booking/cancellation-policy';
import { normalize } from './safety';

const fields = [
  [
    'Orthopedics',
    'العظام والمفاصل',
    /shoulder|knee|back pain|bone|joint|neck|orthop|كتف|ركب|ظهر|عظام|مفصل|رقب/,
  ],
  ['Dentistry', 'الأسنان', /tooth|teeth|dent|gum pain|ضرس|اسنان|لثه/],
  ['Dermatology', 'الجلدية', /rash|skin|acne|dermat|جلد|طفح|حب الشباب/],
  ['Ophthalmology', 'العيون', /eye|vision|ophthalm|عين|عيون|نظر/],
  ['Pediatrics', 'الأطفال', /pediatr|child|baby|طفل|اطفال/],
  ['Neurology', 'المخ والأعصاب', /headache|migraine|neurol|صداع|اعصاب/],
  [
    'ENT',
    'الأنف والأذن والحنجرة',
    /\bent\b|earache|ear pain|throat|sinus|انف|اذن|ودن|حلق/,
  ],
  ['Cardiology', 'القلب', /cardio|heart|قلب/],
] as const;
export function offline(text: string, prior: string[]): Plan {
  const t = normalize(text);
  const match = (s: string) =>
    fields.find(([, , re]) => re.test(normalize(s)))?.[0];
  const specialty =
    match(t) ?? prior.slice().reverse().map(match).find(Boolean) ?? null;
  let intent: Plan['intent'] = 'clarify';
  if (/refund|policy|rule|24[- ]hour|استرداد|سياسه|فلوس|24 ساعه/.test(t))
    intent = 'policy';
  else if (/reschedul|move my|تغيير|اجل|عدل/.test(t)) intent = 'reschedule';
  else if (/cancel|الغي|الغا|كنسل/.test(t)) intent = 'cancel';
  else if (
    /my (next |upcoming )?(appointment|booking)|next appointment|حجزي|حجوزاتي|ميعادي|موعدي|مواعيدي/.test(
      t,
    )
  )
    intent = 'appointments';
  else if (/\bbook\b|احجز/.test(t)) intent = 'book';
  else if (
    /doctor|clinic|fee|slot|available|دكتور|طبيب|عياده|سعر|كشف|متاح/.test(t)
  )
    intent = 'catalog';
  else if (specialty) intent = 'guidance';
  return { intent, specialty, doctor: null, minor: false };
}
export function fieldName(name: string, ar: boolean) {
  return ar ? (fields.find(([key]) => key === name)?.[1] ?? name) : name;
}
const explanations: Record<string, [string, string]> = {
  Orthopedics: [
    'An orthopedic doctor can assess your joints, bones and muscles. Tell them when the pain started and which movements make it worse.',
    'طبيب العظام يقدر يقيّم المفاصل والعظام والعضلات. قول له الوجع بدأ إمتى وإيه الحركات اللي بتزوّده.',
  ],
  Dentistry: [
    'A dentist can examine your teeth and gums. Mention any sensitivity while eating.',
    'طبيب الأسنان يقدر يفحص الأسنان واللثة. وضّح له لو في حساسية مع الأكل.',
  ],
  Dermatology: [
    'A skin specialist can examine skin changes. Mention when they appeared and whether they spread.',
    'طبيب الجلدية يقدر يفحص تغيّرات الجلد. وضّح له بدأت إمتى وهل انتشرت.',
  ],
  Ophthalmology: [
    'An eye doctor can check your vision and examine your eyes. Mention whether one or both eyes are affected.',
    'طبيب العيون يقدر يفحص العين والنظر. وضّح له لو الأعراض في عين واحدة أو الاتنين.',
  ],
  Neurology: [
    'A neurologist can assess headaches and nerve symptoms. Note how often they happen and how long they last.',
    'طبيب الأعصاب يقدر يقيّم الصداع وأعراض الأعصاب. سجّل بتتكرر كام مرة وبتستمر قد إيه.',
  ],
  ENT: [
    'An ENT doctor can examine ear, nose and throat symptoms. Mention any changes in hearing or swallowing.',
    'طبيب الأنف والأذن والحنجرة يقدر يفحص الأعراض دي. وضّح له لو حصل تغيير في السمع أو البلع.',
  ],
  Pediatrics: [
    'A pediatrician cares for children. Tell them the child’s age and how the symptoms have changed.',
    'طبيب الأطفال يقدر يقيّم حالة الطفل. وضّح له السن وتطوّر الأعراض.',
  ],
  Cardiology: [
    'A cardiologist assesses heart concerns. Describe when symptoms occur and how long they last.',
    'طبيب القلب يقدر يقيّم مشاكل القلب. وضّح له الأعراض بتظهر إمتى وبتستمر قد إيه.',
  ],
};
export function introduction(name: string, lang: number) {
  const label = fieldName(name, lang === 1);
  const explanation = explanations[name]?.[lang] ?? '';
  return (
    (lang
      ? 'ممكن تبدأ بتخصص ' + label + ' للتقييم. '
      : 'Consider ' + label + ' for an assessment. ') +
    explanation +
    ' '
  );
}
const h = FREE_WINDOW_HOURS;
const days = REFUND_BUSINESS_DAYS.min + '–' + REFUND_BUSINESS_DAYS.max;
export const copy = {
  disclaimer: [
    'General information only. This does not replace advice from a qualified doctor.',
    'دي معلومات عامة، ومش بديل عن استشارة طبيب.',
  ],
  minor: [
    'Please involve a parent or guardian and see a doctor together.',
    'ضروري تكلم ولي أمرك وتراجعوا طبيب مع بعض.',
  ],
  urgent: [
    'This could be an emergency. Call local emergency services now. Do not wait for a chat reply or a booking.',
    'دي ممكن تكون حالة طارئة. اتصل بالإسعاف فورًا. ما تستناش رد الشات أو الحجز.',
  ],
  privacy: [
    'I can only help with your own appointments.',
    'أقدر أساعدك في مواعيدك الشخصية بس.',
  ],
  refuse: [
    'I cannot diagnose, prescribe or suggest a dose. Please see a doctor for an assessment.',
    'مقدرش أشخّص أو أوصف علاج أو أحدد جرعة. راجع طبيب عشان يقيّم حالتك.',
  ],
  login: ['Sign in to view your appointments.', 'سجّل دخول عشان تشوف مواعيدك.'],
  policy: [
    'Cancel at least ' +
      h +
      ' hours before your appointment for a full refund (' +
      days +
      ' business days). Later cancellations are not refunded. You can reschedule once at least ' +
      h +
      ' hours ahead.',
    'لو لغيت قبل الموعد بـ ' +
      h +
      ' ساعة أو أكتر، المبلغ بيرجع بالكامل خلال ' +
      days +
      ' أيام عمل. بعد كده مفيش استرداد. تقدر تغيّر الموعد مرة واحدة قبلها بـ ' +
      h +
      ' ساعة على الأقل.',
  ],
  book: [
    'Choose a doctor, clinic and free time, then confirm payment in checkout. I cannot book for you.',
    'اختار الطبيب والعيادة والميعاد المتاح وأكد الدفع بنفسك. مقدرش أحجز مكانك.',
  ],
  cancel: [
    'Open My Bookings, choose the appointment and review the refund before confirming cancellation. Nothing was changed.',
    'افتح حجوزاتي واختار الموعد وراجع الاسترداد قبل تأكيد الإلغاء. مفيش تغيير حصل.',
  ],
  reschedule: [
    'Open My Bookings and confirm a new available time there. Nothing was changed.',
    'افتح حجوزاتي واختار ميعاد متاح وأكد التغيير هناك. مفيش تغيير حصل.',
  ],
  appointments: [
    'Your upcoming confirmed visits (Cairo time)',
    'مواعيدك المؤكدة الجاية بتوقيت القاهرة',
  ],
  empty: [
    'You have no upcoming confirmed appointments.',
    'معندكش مواعيد مؤكدة جاية.',
  ],
  catalog: [
    'Here are matching clinics. Recheck availability before booking.',
    'دي العيادات المطابقة. راجع المواعيد المتاحة قبل الحجز.',
  ],
  missing: [
    'I found no matching active listings. Try doctor search.',
    'ملقتش نتائج مطابقة حاليًا. جرّب البحث عن طبيب.',
  ],
  clarify: [
    'Where is the discomfort and when did it start? A doctor can assess persistent symptoms.',
    'إيه مكان الأعراض وبدأت إمتى؟ لو مستمرة راجع طبيب للتقييم.',
  ],
  retry: [
    'I cannot answer right now. Please try again shortly.',
    'مش قادر أرد دلوقتي. جرّب تاني بعد شوية.',
  ],
  capacity: [
    'AI capacity has been reached. Try doctor search or Ask a Doctor.',
    'وصلنا لحد الاستخدام. جرّب البحث أو اسأل طبيب.',
  ],
  limit: [
    'Daily message limit reached. Please try tomorrow.',
    'وصلت لحد الرسائل اليومي. جرّب بكرة.',
  ],
} as const;
