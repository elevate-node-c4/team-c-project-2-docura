import {
  type CanActivate,
  type ExecutionContext,
  HttpStatus,
  Injectable,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Request } from 'express';
import { createHash, timingSafeEqual } from 'node:crypto';
import { AppException } from '../../common/errors/app.exception';

export const ADMIN_KEY_HEADER = 'x-admin-key';

/**
 * There are no admin accounts in DOCURA. The clinic's back office sends a secret key
 * (ADMIN_API_KEY) instead. A patient's access token does not open these routes.
 */
@Injectable()
export class AdminKeyGuard implements CanActivate {
  constructor(private readonly config: ConfigService) {}

  canActivate(context: ExecutionContext): boolean {
    const key = this.config.get<string>('ADMIN_API_KEY');
    if (!key) {
      throw new AppException(
        HttpStatus.SERVICE_UNAVAILABLE,
        'ADMIN_NOT_CONFIGURED',
        'ADMIN_API_KEY is not set.',
      );
    }
    const request = context.switchToHttp().getRequest<Request>();
    const sent = request.header(ADMIN_KEY_HEADER) ?? '';
    if (!timingSafeEqual(hash(sent), hash(key))) {
      throw new AppException(
        HttpStatus.UNAUTHORIZED,
        'ADMIN_KEY_INVALID',
        'The admin key is missing or wrong.',
      );
    }
    return true;
  }
}

/** timingSafeEqual needs two values of the same length, and hashes always are. */
const hash = (text: string) => createHash('sha256').update(text).digest();
