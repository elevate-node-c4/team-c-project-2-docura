import {
  Controller,
  Delete,
  Header,
  HttpCode,
  HttpStatus,
  Param,
  Put,
  Req,
} from '@nestjs/common';
import { ZodValidationPipe } from '../../../common/pipes/zod.pipe';
import { uuidField } from '../../../common/validation/fields';
import { AuthErrors } from '../../auth/auth.errors';
import type { AuthRequest } from '../../auth/auth.guards';
import { FavoritesService } from './favorites.service';


@Controller('api/doctors/:doctorId/favorite')
export class FavoritesController {
  constructor(private readonly favorites: FavoritesService) {}

  @Put()
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  favorite(
    @Req() request: AuthRequest,
    @Param('doctorId', new ZodValidationPipe(uuidField)) doctorId: string,
  ) {
    return this.favorites.favorite(patientId(request), doctorId);
  }

  @Delete()
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  unfavorite(
    @Req() request: AuthRequest,
    @Param('doctorId', new ZodValidationPipe(uuidField)) doctorId: string,
  ) {
    return this.favorites.unfavorite(patientId(request), doctorId);
  }
}

function patientId(request: AuthRequest): string {
  if (!request.user?.emailVerified) throw AuthErrors.unauthenticated();
  return request.user.userId;
}