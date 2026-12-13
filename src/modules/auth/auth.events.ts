import type { DomainEvent } from '../../common/events/event-bus';
import type { CodePurpose } from '../../database/schema';

export const AuthEventNames = {
  userRegistered: 'user.registered',
  verificationCodeIssued: 'auth.verification_code_issued',
  emailVerified: 'user.email_verified',
  signedOut: 'auth.signed_out',
  signedOutAll: 'auth.signed_out_all',
  refreshTokenReused: 'auth.refresh_token_reused',
  passwordChanged: 'user.password_changed',
} as const;

export type UserRegisteredEvent = DomainEvent<
  typeof AuthEventNames.userRegistered,
  { userId: string }
>;

export type VerificationCodeIssuedEvent = DomainEvent<
  typeof AuthEventNames.verificationCodeIssued,
  {
    userId: string;
    codeId: string;
    purpose: CodePurpose;
    email: string;
    name: string;
    code: string;
    expiresAt: string;
  }
>;

export type EmailVerifiedEvent = DomainEvent<
  typeof AuthEventNames.emailVerified,
  { userId: string; verifiedAt: string }
>;

export type RefreshTokenReusedEvent = DomainEvent<
  typeof AuthEventNames.refreshTokenReused,
  { userId: string; sessionId: string }
>;

export type PasswordChangedEvent = DomainEvent<
  typeof AuthEventNames.passwordChanged,
  {
    userId: string;
    email: string;
    name: string;
    changedAt: string;
  }
>;
