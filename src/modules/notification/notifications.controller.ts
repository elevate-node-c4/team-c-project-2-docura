import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  HttpStatus,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import { ZodValidationPipe } from '../../common/pipes/zod.pipe';
import type { AuthRequest } from '../auth/auth.guards';
import { patientId } from '../auth/patient-id';
import {
  type ListNotificationsQuery,
  listNotificationsSchema,
  type MarkAllReadDto,
  markAllReadSchema,
} from './notifications.dto';
import { NotificationsService } from './notifications.service';

/**
 * The inbox is for verified patients only: with no @GuestAllowed(), the global guard
 * answers a guest with 401 (sign in / sign up) and an unverified account with 403.
 */
@Controller('api/notifications')
export class NotificationsController {
  constructor(private readonly notifications: NotificationsService) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  list(
    @Req() request: AuthRequest,
    @Query(new ZodValidationPipe(listNotificationsSchema))
    query: ListNotificationsQuery,
  ) {
    return this.notifications.list(patientId(request), query);
  }

  /** What the Home bell shows. */
  @Get('unread-count')
  @Header('Cache-Control', 'no-store')
  async unreadCount(@Req() request: AuthRequest) {
    const unreadCount = await this.notifications.unreadCount(
      patientId(request),
    );
    return { unreadCount, hasUnread: unreadCount > 0 };
  }

  @Post('read-all')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  markAllRead(
    @Req() request: AuthRequest,
    @Body(new ZodValidationPipe(markAllReadSchema)) body: MarkAllReadDto,
  ) {
    return this.notifications.markAllRead(patientId(request), body);
  }
}
