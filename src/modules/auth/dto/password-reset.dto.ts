import { z } from 'zod';
import {
  emailField,
  newPasswordField,
  passwordsMatch,
  requiredString,
  verificationCodeField,
} from '../../../common/validation/fields';

export const forgotPasswordSchema = z.strictObject({
  email: emailField,
});
export type ForgotPasswordDto = z.output<typeof forgotPasswordSchema>;

export const verifyResetOtpSchema = z.strictObject({
  email: emailField,
  code: verificationCodeField,
});
export type VerifyResetOtpDto = z.output<typeof verifyResetOtpSchema>;

export const resetPasswordSchema = z
  .strictObject({
    resetToken: requiredString().min(1, {
      error: 'This field is required',
    }),
    newPassword: newPasswordField,
    confirmPassword: requiredString(),
  })
  .refine((data) => data.newPassword === data.confirmPassword, {
    path: ['confirmPassword'],
    error: 'Passwords do not match',
    when: ({ value }) => {
      const data = value as Partial<Record<string, unknown>> | undefined;
      return (
        typeof data?.newPassword === 'string' &&
        typeof data.confirmPassword === 'string'
      );
    },
  });
export type ResetPasswordDto = z.output<typeof resetPasswordSchema>;
