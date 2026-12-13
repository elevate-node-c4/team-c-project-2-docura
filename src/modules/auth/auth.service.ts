import { Injectable } from '@nestjs/common';
import * as bcrypt from 'bcrypt';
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
import { GuestPromotionService } from './guest-promotion.service';
import { OTP_LIMITS, OtpRateLimiter } from './otp-rate-limiter.service';
import { LoginRateLimiter } from './login-rate-limiter.service';
import { UsersRepository } from './repositories/users.repository';
import { type AuthTokens, SessionsService } from './sessions.service';
import {
  CODE_TTL_SECONDS,
  type CodeFailure,
  type IssuedCode,
  VerificationCodesService,
} from './verification-codes.service';

const PURPOSE = 'email_verification';
const BCRYPT_ROUNDS = 12;

// Used for unknown emails to keep password-check timing comparable.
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

    // A correct password resets the consecutive-failure counter.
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

    await this.limiter.reserve(PURPOSE, dto.email, 'first');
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

      const issued = await this.codes.issue(tx, user.id, PURPOSE);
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
    this.publishCodeIssued(user, issued);
    return tokens;
  }

  async resendVerificationCode({ email }: ResendVerificationCodeDto) {
    await this.limiter.reserve(PURPOSE, email, 'resend');

    const issued = await this.db.transaction(async (tx) => {
      const user = await this.users.findByEmailForUpdate(tx, email);
      if (!user || user.emailVerifiedAt) return null;
      return { user, code: await this.codes.issue(tx, user.id, PURPOSE) };
    });

    if (!issued) {
      return this.codeSentResponse(
        email,
        new Date(Date.now() + CODE_TTL_SECONDS * 1000),
      );
    }
    this.publishCodeIssued(issued.user, issued.code);
    return this.codeSentResponse(issued.user.email, issued.code.expiresAt);
  }

  async verifyEmail({ email, code }: VerifyEmailDto, guestToken?: string) {
    const user = await this.users.findByEmail(email);
    if (!user) throw AuthErrors.codeNoLongerValid();
    if (user.emailVerifiedAt) throw AuthErrors.emailAlreadyVerified();

    const outcome = await this.db.transaction(async (tx) => {
      const check = await this.codes.consume(tx, user.id, PURPOSE, code);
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

  private publishCodeIssued(
    user: { id: string; name: string; email: string },
    issued: IssuedCode,
  ): void {
    this.events.publish(
      createEvent(AuthEventNames.verificationCodeIssued, {
        userId: user.id,
        codeId: issued.codeId,
        purpose: PURPOSE,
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