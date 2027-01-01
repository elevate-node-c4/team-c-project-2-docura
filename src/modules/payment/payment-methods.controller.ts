import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Req,
} from '@nestjs/common';
import { ZodValidationPipe } from '../../common/pipes/zod.pipe';
import { AuthErrors } from '../auth/auth.errors';
import type { AuthRequest } from '../auth/auth.guards';
import {
  type AddCardDto,
  addCardSchema,
  type EditCardDto,
  editCardSchema,
} from './payment-methods.dto';
import { PaymentMethodsService } from './payment-methods.service';

/**
 * Saved cards and the price summary (BOOK-3). These routes have no access
 * decorator, so only verified patients reach them (see auth.guards.ts).
 * `no-store`: card data is never kept in a cache (requirements §2.3).
 *
 * Answers use the same { code, message, data } shape as sign-in and favorites.
 */
@Controller('api/payment')
export class PaymentMethodsController {
  constructor(private readonly payment: PaymentMethodsService) {}

  @Get('cards')
  @Header('Cache-Control', 'no-store')
  async list(@Req() request: AuthRequest) {
    const data = await this.payment.list(userIdOf(request));
    return { code: 'CARDS_LISTED', message: 'Your saved cards', data };
  }

  @Post('cards')
  @Header('Cache-Control', 'no-store')
  async add(
    @Req() request: AuthRequest,
    @Body(new ZodValidationPipe(addCardSchema)) body: AddCardDto,
  ) {
    const data = await this.payment.add(userIdOf(request), body);
    return { code: 'CARD_SAVED', message: 'Card saved', data };
  }

  @Patch('cards/:cardId')
  @Header('Cache-Control', 'no-store')
  async edit(
    @Req() request: AuthRequest,
    @Param('cardId', ParseUUIDPipe) cardId: string,
    @Body(new ZodValidationPipe(editCardSchema)) body: EditCardDto,
  ) {
    const data = await this.payment.edit(userIdOf(request), cardId, body);
    return { code: 'CARD_UPDATED', message: 'Card updated', data };
  }

  @Delete('cards/:cardId')
  @HttpCode(204)
  remove(
    @Req() request: AuthRequest,
    @Param('cardId', ParseUUIDPipe) cardId: string,
  ) {
    return this.payment.remove(userIdOf(request), cardId);
  }

  @Get('holds/:holdId/summary')
  @Header('Cache-Control', 'no-store')
  async summary(
    @Req() request: AuthRequest,
    @Param('holdId', ParseUUIDPipe) holdId: string,
  ) {
    const data = await this.payment.priceSummary(userIdOf(request), holdId);
    return { code: 'PRICE_SUMMARY', message: 'Booking price', data };
  }
}

export function userIdOf(request: AuthRequest): string {
  if (!request.user) throw AuthErrors.unauthenticated();
  return request.user.userId;
}
