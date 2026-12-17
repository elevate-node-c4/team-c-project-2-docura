import {
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Headers,
  Post,
  Req,
} from '@nestjs/common';
import { z } from 'zod';
import { ZodValidationPipe } from '../../common/pipes/zod.pipe';
import { Public, SignedIn, type AuthUser } from './auth.guards';
import { GUEST_TOKEN_HEADER } from './guest-sessions.service';
import { AuthService } from './auth.service';
import { SessionsService } from './sessions.service';
import {
  type ForgotPasswordDto,
  forgotPasswordSchema,
  type ResetPasswordDto,
  resetPasswordSchema,
  type VerifyResetOtpDto,
  verifyResetOtpSchema,
} from './dto/password-reset.dto';
import {
  type RegisterDto,
  registerSchema,
  type ResendVerificationCodeDto,
  resendVerificationCodeSchema,
  type SignInDto,
  signInSchema,
  type VerifyEmailDto,
  verifyEmailSchema,
} from './dto/registration.dto';

const refreshSchema = z.strictObject({
  refreshToken: z.string().min(1).max(512),
});

type RefreshDto = z.infer<typeof refreshSchema>;

interface AuthenticatedRequest {
  user: AuthUser;
}

@Controller('api/auth')
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly sessions: SessionsService,
  ) {}

  @Public()
  @Post('sign-in')
  @HttpCode(HttpStatus.OK)
  signIn(@Body(new ZodValidationPipe(signInSchema)) dto: SignInDto) {
    return this.auth.signIn(dto);
  }

  @Public()
  @Post('refresh')
  @HttpCode(HttpStatus.OK)
  refresh(@Body(new ZodValidationPipe(refreshSchema)) dto: RefreshDto) {
    return this.sessions.refresh(dto.refreshToken);
  }

  @SignedIn()
  @Post('sign-out')
  @HttpCode(HttpStatus.OK)
  async signOut(@Req() request: AuthenticatedRequest) {
    await this.sessions.signOut(request.user.sessionId);

    return {
      code: 'SIGNED_OUT',
      message: 'You have signed out successfully.',
    };
  }

  @SignedIn()
  @Post('sign-out-all')
  @HttpCode(HttpStatus.OK)
  async signOutAll(@Req() request: AuthenticatedRequest) {
    const sessionsEnded = await this.sessions.signOutAll(request.user.userId);

    return {
      code: 'SIGNED_OUT_ALL',
      message: 'You have signed out from all devices.',
      data: { sessionsEnded },
    };
  }

  @Public()
  @Post('register')
  register(@Body(new ZodValidationPipe(registerSchema)) dto: RegisterDto) {
    return this.auth.register(dto);
  }

  @Public()
  @Post('verify-email')
  @HttpCode(HttpStatus.OK)
  verifyEmail(
    @Body(new ZodValidationPipe(verifyEmailSchema)) dto: VerifyEmailDto,
    @Headers(GUEST_TOKEN_HEADER) guestToken?: string,
  ) {
    return this.auth.verifyEmail(dto, guestToken);
  }

  @Public()
  @Post('resend-verification-code')
  @HttpCode(HttpStatus.OK)
  resendVerificationCode(
    @Body(new ZodValidationPipe(resendVerificationCodeSchema))
    dto: ResendVerificationCodeDto,
  ) {
    return this.auth.resendVerificationCode(dto);
  }

  @Public()
  @Post('forgot-password')
  @HttpCode(HttpStatus.OK)
  forgotPassword(
    @Body(new ZodValidationPipe(forgotPasswordSchema)) dto: ForgotPasswordDto,
  ) {
    return this.auth.forgotPassword(dto);
  }

  @Public()
  @Post('resend-reset-code')
  @HttpCode(HttpStatus.OK)
  resendResetCode(
    @Body(new ZodValidationPipe(forgotPasswordSchema)) dto: ForgotPasswordDto,
  ) {
    return this.auth.resendResetCode(dto);
  }

  @Public()
  @Post('verify-reset-otp')
  @HttpCode(HttpStatus.OK)
  verifyResetOtp(
    @Body(new ZodValidationPipe(verifyResetOtpSchema)) dto: VerifyResetOtpDto,
  ) {
    return this.auth.verifyResetOtp(dto);
  }

  @Public()
  @Post('reset-password')
  @HttpCode(HttpStatus.OK)
  resetPassword(
    @Body(new ZodValidationPipe(resetPasswordSchema)) dto: ResetPasswordDto,
  ) {
    return this.auth.resetPassword(dto);
  }
}
