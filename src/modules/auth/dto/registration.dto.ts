
import { z } from 'zod';
import {
  emailField,
  genderField,
  nameField,
  newPasswordField,
  passwordsMatch,
  phoneField,
  requiredString,
  verificationCodeField,
} from '../../../common/validation/fields';

export const registerSchema = z
  .strictObject({
    name: nameField,
    email: emailField,
    phone: phoneField,
    gender: genderField,
    password: newPasswordField,
    confirmPassword: requiredString(),
  })
  .refine(passwordsMatch.check, passwordsMatch.params);

export type RegisterDto = z.output<typeof registerSchema>;

export const signInSchema = z.strictObject({
  email: emailField,
  password: requiredString(),
});

export type SignInDto = z.output<typeof signInSchema>;

export const verifyEmailSchema = z.strictObject({
  email: emailField,
  code: verificationCodeField,
});

export type VerifyEmailDto = z.output<typeof verifyEmailSchema>;

export const resendVerificationCodeSchema = z.strictObject({
  email: emailField,
});

export type ResendVerificationCodeDto = z.output<
  typeof resendVerificationCodeSchema
>;
