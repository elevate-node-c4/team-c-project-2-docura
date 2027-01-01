import { z } from 'zod';
import {
  fieldError,
  genderField,
  requiredString,
  uuidField,
  ValidationMessages,
} from '../../../common/validation/fields';

const { REQUIRED } = ValidationMessages;

const INVALID_AGE = 'Please enter an age between 1 and 120';

const textField = (max: number) =>
  requiredString()
    .trim()
    .min(1, { error: REQUIRED })
    .max(max, { error: `Please use ${max} characters or less` });

export const askDoctorSchema = z.strictObject({
  specialtyId: z.uuid({ error: fieldError }),
  concern: textField(50),
  symptoms: textField(250),
  gender: genderField,
  age: z
    .number({ error: fieldError })
    .int({ error: INVALID_AGE })
    .min(1, { error: INVALID_AGE })
    .max(120, { error: INVALID_AGE }),
});

export const answerSchema = z.strictObject({ answer: textField(2000) });

const pageFields = {
  page: z.coerce.number().int().min(1).max(1000).default(1),
  limit: z.coerce.number().int().min(1).max(50).default(10),
};
export const myQuestionsSchema = z.strictObject(pageFields);
export const waitingQuestionsSchema = z.strictObject({
  specialtyId: uuidField.optional(),
  ...pageFields,
});

export type AskDoctorDto = z.output<typeof askDoctorSchema>;
export type AnswerDto = z.output<typeof answerSchema>;
export type MyQuestionsDto = z.output<typeof myQuestionsSchema>;
export type WaitingQuestionsDto = z.output<typeof waitingQuestionsSchema>;
