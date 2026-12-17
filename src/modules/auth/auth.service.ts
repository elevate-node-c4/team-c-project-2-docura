import { Injectable } from '@nestjs/common';
import * as bcrypt from 'bcrypt';
import { setTimeout as sleep } from 'node:timers/promises';
import type { AppException } from '../../common/errors/app.exception';
import { createEvent, EventBus } from '../../common/events/event-bus';
import { maskEmail } from '../../common/utils/mask-email';
import { type Database, InjectDb } from '../../database/database.module';
import type { User } from '../../database/schema';
import { AuthErrors } from './auth.errors';
import { AuthEventNames } from './auth.events';
import type {
  RegisterDto,
  ResendVerificationCodeDto,
  SignInDto,
  VerifyEmailDto,
} from './dto/registration.dto';
import type {
  ForgotPasswordDto,
  ResetPasswordDto,
  VerifyResetOtpDto,
} from './dto/password-reset.dto';
import { GuestPromotionService } from './guest-promotion.service';
import { OTP_LIMITS, OtpRateLimiter } from './otp-rate-limiter.service';
import { LoginRateLimiter } from './login-rate-limiter.service';
import { PasswordResetAuthorizationsRepository } from './repositories/password-reset-authorizations.repository';
import { UsersRepository } from './repositories/users.repository';
import { type AuthTokens, SessionsService } from './sessions.service';
import {
  CODE_TTL_SECONDS,
  type CodeFailure,
  type IssuedCode,
  VerificationCodesService,
} from './verification-codes.service';

const EMAIL_VERIFICATION = 'email_verification';
const PASSWORD_RESET = 'password_reset';
const BCRYPT_ROUNDS = 12;


export const RESET_MIN_RESPONSE_MS = 300;

async function atLeast<T>(ms: number, work: () => Promise<T>): Promise<T> {
  const started = Date.now();
  try {
    return await work();
  } finally {
    const left = ms - (Date.now() - started);
    if (left > 0) await sleep(left);
  }
}

const DUMMY_PASSWORD_HASH = bcrypt.hashSync(
  'docura-invalid-login-placeholder',
  BCRYPT_ROUNDS,
);

@Injectable()
export class AuthService {
  constructor(
    @InjectDb() private readonly db: Database,
    private readonly users: UsersRepository,
    private readonly codes: VerificationCodesService,
    private readonly limiter: OtpRateLimiter,
    private readonly loginLimiter: LoginRateLimiter,
    private readonly sessions: SessionsService,
    private readonly resetAuthorizations: PasswordResetAuthorizationsRepository,
    private readonly events: EventBus,
    private readonly guestPromotion: GuestPromotionService,
  ) {}

  async signIn(dto: SignInDto) {
    const email = dto.email.trim().toLowerCase();

    await this.loginLimiter.assertNotLocked(email);

    const user = await this.users.findByEmailForSignIn(email);

    const passwordMatches = await bcrypt.compare(
      dto.password,
      user?.passwordHash ?? DUMMY_PASSWORD_HASH,
    );

    if (!user || !passwordMatches) {
      await this.loginLimiter.recordFailure(email);
      throw AuthErrors.invalidCredentials();
    }

    await this.loginLimiter.reset(email);

    if (!user.emailVerifiedAt) {
      throw AuthErrors.emailNotVerified();
    }

    const tokens = await this.db.transaction((tx) =>
      this.sessions.start(tx, {
        id: user.id,
        emailVerified: true,
      }),
    );

    return {
      code: 'SIGNED_IN',
      message: 'You have signed in successfully',
      data: {
        user: {
          id: user.id,
          name: user.name,
          email: user.email,
          emailVerified: true,
        },
        tokens,
      },
    };
  }

  async register(dto: RegisterDto): Promise<AuthTokens> {
    const existing = await this.users.findByEmail(dto.email);
    if (existing?.emailVerifiedAt) throw AuthErrors.emailAlreadyRegistered();

    await this.limiter.reserve(EMAIL_VERIFICATION, dto.email, 'first');
    const passwordHash = await bcrypt.hash(dto.password, BCRYPT_ROUNDS);

    const result = await this.db.transaction(async (tx) => {
      const user = await this.users.saveUnverified(tx, {
        name: dto.name,
        email: dto.email,
        phone: dto.phone,
        gender: dto.gender,
        passwordHash,
      });
      if (!user) return null;
      if (!user.isNew) await this.sessions.endAll(tx, user.id);

      const issued = await this.codes.issue(tx, user.id, EMAIL_VERIFICATION);
      const tokens = await this.sessions.start(tx, {
        id: user.id,
        emailVerified: false,
      });
      return { user, issued, tokens };
    });
    if (!result) throw AuthErrors.emailAlreadyRegistered();

    const { user, issued, tokens } = result;
    if (user.isNew) {
      this.events.publish(
        createEvent(AuthEventNames.userRegistered, { userId: user.id }),
      );
    }
    this.publishCodeIssued(user, issued, EMAIL_VERIFICATION);
    return tokens;
  }

  async resendVerificationCode({ email }: ResendVerificationCodeDto) {
    await this.limiter.reserve(EMAIL_VERIFICATION, email, 'resend');

    const issued = await this.db.transaction(async (tx) => {
      const user = await this.users.findByEmailForUpdate(tx, email);
      if (!user || user.emailVerifiedAt) return null;
      return {
        user,
        code: await this.codes.issue(tx, user.id, EMAIL_VERIFICATION),
      };
    });

    if (!issued) {
      return this.codeSentResponse(
        email,
        new Date(Date.now() + CODE_TTL_SECONDS * 1000),
      );
    }
    this.publishCodeIssued(issued.user, issued.code, EMAIL_VERIFICATION);
    return this.codeSentResponse(issued.user.email, issued.code.expiresAt);
  }

  async verifyEmail({ email, code }: VerifyEmailDto, guestToken?: string) {
    const user = await this.users.findByEmail(email);
    if (!user) throw AuthErrors.codeNoLongerValid();
    if (user.emailVerifiedAt) throw AuthErrors.emailAlreadyVerified();

    const outcome = await this.db.transaction(async (tx) => {
      const check = await this.codes.consume(
        tx,
        user.id,
        EMAIL_VERIFICATION,
        code,
      );
      if (!check.ok) return check;

      const verified = await this.users.markEmailVerified(tx, user.id);
      const tokens = await this.sessions.start(tx, {
        id: verified.id,
        emailVerified: true,
      });
      const bookingResume = await this.guestPromotion.claim(
        tx,
        verified.id,
        guestToken,
      );
      return { ok: true as const, user: verified, tokens, bookingResume };
    });
    if (!outcome.ok) throw codeFailureError(outcome);

    this.events.publish(
      createEvent(AuthEventNames.emailVerified, {
        userId: outcome.user.id,
        verifiedAt: (outcome.user.emailVerifiedAt ?? new Date()).toISOString(),
      }),
    );
    return {
      code: 'EMAIL_VERIFIED',
      message: 'Your email has been verified',
      data: {
        user: toPublicUser(outcome.user),
        tokens: outcome.tokens,
        ...(outcome.bookingResume && { bookingResume: outcome.bookingResume }),
      },
    };
  }

  forgotPassword({ email }: ForgotPasswordDto) {
    return atLeast(RESET_MIN_RESPONSE_MS, () =>
      this.sendResetCode(email, 'first'),
    );
  }

  resendResetCode({ email }: ForgotPasswordDto) {
    return atLeast(RESET_MIN_RESPONSE_MS, () =>
      this.sendResetCode(email, 'resend'),
    );
  }


  private async sendResetCode(email: string, kind: 'first' | 'resend') {
    await this.limiter.reserve(PASSWORD_RESET, email, kind);

    const issued = await this.db.transaction(async (tx) => {
      const user = await this.users.findByEmailForUpdate(tx, email);
      if (!user) return null;
      return {
        user,
        code: await this.codes.issue(tx, user.id, PASSWORD_RESET),
      };
    });

    if (issued) {
      this.publishCodeIssued(issued.user, issued.code, PASSWORD_RESET);
      return this.resetCodeSentResponse(
        issued.user.email,
        issued.code.expiresAt,
      );
    }
    return this.resetCodeSentResponse(
      email,
      new Date(Date.now() + CODE_TTL_SECONDS * 1000),
    );
  }

  verifyResetOtp(dto: VerifyResetOtpDto) {
    return atLeast(RESET_MIN_RESPONSE_MS, () => this.checkResetCode(dto));
  }

  private async checkResetCode({ email, code }: VerifyResetOtpDto) {
    const user = await this.users.findByEmail(email);
    if (!user) throw AuthErrors.resetCodeInvalid();

    const outcome = await this.db.transaction(async (tx) => {
      const locked = await this.users.findAuthByIdForUpdate(tx, user.id);
      if (!locked)
        return { ok: false as const, reason: 'NO_ACTIVE_CODE' as const };

      const check = await this.codes.consume(
        tx,
        locked.id,
        PASSWORD_RESET,
        code,
      );
      if (!check.ok) return check;

      const reset = await this.resetAuthorizations.create(tx, locked.id);
      return { ok: true as const, reset };
    });
    if (!outcome.ok) throw AuthErrors.resetCodeInvalid();

    return {
      code: 'RESET_CODE_VERIFIED',
      message: 'Code verified. You can now set a new password.',
      data: {
        resetToken: outcome.reset.token,
        resetTokenExpiresAt: outcome.reset.expiresAt.toISOString(),
      },
    };
  }

  async resetPassword(dto: ResetPasswordDto) {
    const result = await this.db.transaction(async (tx) => {
      const authorization = await this.resetAuthorizations.findActiveForUpdate(
        tx,
        dto.resetToken,
      );
      if (!authorization)
        return { ok: false as const, reason: 'INVALID_TOKEN' as const };

      const user = await this.users.findAuthByIdForUpdate(
        tx,
        authorization.userId,
      );
      if (!user)
        return { ok: false as const, reason: 'INVALID_TOKEN' as const };

      const samePassword = await bcrypt.compare(
        dto.newPassword,
        user.passwordHash,
      );
      if (samePassword) {
        return { ok: false as const, reason: 'SAME_PASSWORD' as const };
      }

      const passwordHash = await bcrypt.hash(dto.newPassword, BCRYPT_ROUNDS);
      await this.users.updatePasswordHash(tx, user.id, passwordHash);
      await this.sessions.endAll(tx, user.id);
      await this.resetAuthorizations.consume(tx, authorization.id);
      await this.resetAuthorizations.invalidateAllForUser(tx, user.id);
      await this.codes.invalidateLive(tx, user.id, PASSWORD_RESET);

      return {
        ok: true as const,
        user,
      };
    });

    if (!result.ok) {
      if (result.reason === 'SAME_PASSWORD')
        throw AuthErrors.passwordSameAsCurrent();
      throw AuthErrors.resetTokenInvalid();
    }


    await this.loginLimiter.reset(result.user.email).catch(() => undefined);

    this.events.publish(
      createEvent(AuthEventNames.passwordChanged, {
        userId: result.user.id,
        email: result.user.email,
        name: result.user.name,
        changedAt: new Date().toISOString(),
      }),
    );

    return {
      code: 'PASSWORD_RESET_SUCCESS',
      message:
        'Your password has been reset. Please sign in with your new password.',
    };
  }

  private publishCodeIssued(
    user: { id: string; name: string; email: string },
    issued: IssuedCode,
    purpose: 'email_verification' | 'password_reset',
  ): void {
    this.events.publish(
      createEvent(AuthEventNames.verificationCodeIssued, {
        userId: user.id,
        codeId: issued.codeId,
        purpose,
        email: user.email,
        name: user.name,
        code: issued.code,
        expiresAt: issued.expiresAt.toISOString(),
      }),
    );
  }

  private codeSentResponse(email: string, expiresAt: Date) {
    const maskedEmail = maskEmail(email);
    return {
      code: 'VERIFICATION_CODE_SENT',
      message: `Please enter the 4 digit code sent to ${maskedEmail}`,
      data: {
        email: maskedEmail,
        codeExpiresAt: expiresAt.toISOString(),
        codeExpiresInSeconds: CODE_TTL_SECONDS,
        resendAvailableInSeconds: OTP_LIMITS.COOLDOWN_SECONDS,
      },
    };
  }

  private resetCodeSentResponse(email: string, expiresAt: Date) {
    const maskedEmail = maskEmail(email);
    return {
      code: 'PASSWORD_RESET_CODE_SENT',
      message: `If an account exists for ${maskedEmail}, a 4 digit code has been sent.`,
      data: {
        email: maskedEmail,
        codeExpiresAt: expiresAt.toISOString(),
        codeExpiresInSeconds: CODE_TTL_SECONDS,
        resendAvailableInSeconds: OTP_LIMITS.COOLDOWN_SECONDS,
      },
    };
  }
}

function codeFailureError(failure: CodeFailure): AppException {
  switch (failure.reason) {
    case 'WRONG_CODE':
      return AuthErrors.codeIncorrect(failure.attemptsLeft);
    case 'EXPIRED':
      return AuthErrors.codeExpired();
    case 'TOO_MANY_ATTEMPTS':
      return AuthErrors.codeAttemptsExceeded();
    case 'NO_ACTIVE_CODE':
      return AuthErrors.codeNoLongerValid();
  }
}

function toPublicUser(user: User) {
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    phone: user.phone,
    gender: user.gender,
    emailVerified: user.emailVerifiedAt !== null,
    createdAt: user.createdAt.toISOString(),
  };
}
