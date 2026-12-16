import { pgEnum } from 'drizzle-orm/pg-core';

export const genderEnum = pgEnum('gender', ['male', 'female']);

export const codePurposeEnum = pgEnum('code_purpose', [
  'email_verification',
  'password_reset',
]);

export const doctorTitleEnum = pgEnum('doctor_title', [
  'professor',
  'consultant',
  'specialist',
]);

export const placeTypeEnum = pgEnum('place_type', [
  'clinic',
  'center',
  'hospital',
]);

export type Gender = (typeof genderEnum.enumValues)[number];
export type CodePurpose = (typeof codePurposeEnum.enumValues)[number];
