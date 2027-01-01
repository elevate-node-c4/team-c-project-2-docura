import {
  Body,
  Controller,
  Header,
  Headers,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  type RawBodyRequest,
  Req,
} from '@nestjs/common';
import type { Request } from 'express';
import { ZodValidationPipe } from '../../common/pipes/zod.pipe';
import { type AuthRequest, Public } from '../auth/auth.guards';
import { type CheckoutDto, checkoutSchema } from './checkout.dto';
import { CheckoutService } from './checkout.service';
import { userIdOf } from './payment-methods.controller';
import { PaymentErrors } from './payment.errors';

const IDEMPOTENCY_KEY = /^[\w-]{1,100}$/;

/**
 * The Confirm button (BOOK-4). The first two routes need a verified patient, like the
 * saved cards. The app looks at `code` in the answer to know which screen to show.
 */
@Controller('api/payment')
export class CheckoutController {
  constructor(private readonly checkout: CheckoutService) {}

  @Post('checkout')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  pay(
    @Req() request: AuthRequest,
    @Headers('idempotency-key') key: string | undefined,
    @Body(new ZodValidationPipe(checkoutSchema)) body: CheckoutDto,
  ) {
    if (!key || !IDEMPOTENCY_KEY.test(key)) {
      throw PaymentErrors.idempotencyKeyRequired();
    }
    return this.checkout.pay(userIdOf(request), key, body);
  }

  @Post('checkout/:paymentId/finish')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  finish(
    @Req() request: AuthRequest,
    @Param('paymentId', ParseUUIDPipe) paymentId: string,
  ) {
    return this.checkout.finish(userIdOf(request), paymentId);
  }

  /** Called by Stripe, not by the app. The signature proves that it is Stripe. */
  @Post('stripe/webhook')
  @Public()
  @HttpCode(200)
  async webhook(
    @Req() request: RawBodyRequest<Request>,
    @Headers('stripe-signature') signature: string | undefined,
  ) {
    if (!request.rawBody || !signature) throw PaymentErrors.invalidWebhook();
    await this.checkout.handleWebhook(request.rawBody, signature);
    return { received: true };
  }
}
