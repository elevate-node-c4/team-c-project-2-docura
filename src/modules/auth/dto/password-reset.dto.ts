import { z } from 'zod';
import {
  emailField,
  newPasswordField,
  requiredString,
  ValidationMessages,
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
    // 43 characters in practice (32 random bytes, base64url); the cap stops huge input.
    resetToken: requiredString()
      .min(1, { error: ValidationMessages.REQUIRED })
      .max(512, { error: ValidationMessages.INVALID }),
    newPassword: newPasswordField,
    confirmPassword: requiredString(),
  })
  .refine((data) => data.newPassword === data.confirmPassword, {
    path: ['confirmPassword'],
    error: ValidationMessages.PASSWORDS_DO_NOT_MATCH,
    when: ({ value }) => {
      const data = value as Partial<Record<string, unknown>> | undefined;
      return (
        typeof data?.newPassword === 'string' &&
        typeof data.confirmPassword === 'string'
      );
    },
  });
export type ResetPasswordDto = z.output<typeof resetPasswordSchema>;
