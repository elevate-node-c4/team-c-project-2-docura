
import {
  type MiddlewareConsumer,
  Module,
  type NestModule,
} from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { ConfigService } from '@nestjs/config';
import { JwtModule } from '@nestjs/jwt';
import { CorrelationIdMiddleware } from '../../common/events/correlation-id';
import { MailModule } from '../../mail/mail.module';
import { AuthController } from './auth.controller';
import {
  AccessTokenGuard,
  EmailVerifiedGuard,
  RouteAccessGuard,
} from './auth.guards';
import { AuthService } from './auth.service';
import { GuestAiQuotaService } from './guest-ai-quota.service';
import { GuestController } from './guest.controller';
import { GuestHistoryService } from './guest-history.service';
import { GuestPromotionService } from './guest-promotion.service';
import { GuestSessionsService } from './guest-sessions.service';
import { LoginRateLimiter } from './login-rate-limiter.service';
import { OtpRateLimiter } from './otp-rate-limiter.service';
import { PasswordResetAuthorizationsRepository } from './repositories/password-reset-authorizations.repository';
import { SessionsRepository } from './repositories/sessions.repository';
import { UsersRepository } from './repositories/users.repository';
import { VerificationCodesRepository } from './repositories/verification-codes.repository';
import { SessionsService } from './sessions.service';
import { VerificationCodesService } from './verification-codes.service';
import { VerificationEmailConsumer } from './verification-email.consumer';

@Module({
  imports: [
    MailModule,
    JwtModule.registerAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService) => ({
        secret: config.getOrThrow<string>('JWT_ACCESS_SECRET'),
      }),
    }),
  ],
  controllers: [AuthController, GuestController],
  providers: [
    AuthService,
    UsersRepository,
    VerificationCodesRepository,
    PasswordResetAuthorizationsRepository,
    SessionsRepository,
    VerificationCodesService,
    OtpRateLimiter,
    LoginRateLimiter,
    SessionsService,
    VerificationEmailConsumer,
    GuestAiQuotaService,
    GuestHistoryService,
    GuestPromotionService,
    GuestSessionsService,
    { provide: APP_GUARD, useClass: RouteAccessGuard },
    AccessTokenGuard,
    EmailVerifiedGuard,
  ],
  exports: [
    JwtModule,
    GuestAiQuotaService,
    GuestHistoryService,
    GuestPromotionService,
    AccessTokenGuard,
    EmailVerifiedGuard,
    VerificationCodesService,
    OtpRateLimiter,
    LoginRateLimiter,
    SessionsService,
  ],
})
export class AuthModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer
      .apply(CorrelationIdMiddleware)
      .forRoutes(AuthController, GuestController);
  }
}
