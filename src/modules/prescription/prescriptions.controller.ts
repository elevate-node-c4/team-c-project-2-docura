import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
  StreamableFile,
} from '@nestjs/common';
import { ZodValidationPipe } from '../../common/pipes/zod.pipe';
import type { AuthRequest } from '../auth/auth.guards';
import { patientId } from '../auth/patient-id';
import {
  type DownloadDto,
  type DownloadLinkDto,
  downloadLinkSchema,
  downloadSchema,
} from './prescriptions.dto';
import { PrescriptionsService } from './prescriptions.service';

/** Download Prescription (BOOK-5). Both routes need the signed-in owner. */
@Controller('api/appointments/:appointmentId/prescription')
export class PrescriptionsController {
  constructor(private readonly prescriptions: PrescriptionsService) {}

  @Post('download-link')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async link(
    @Req() request: AuthRequest,
    @Param('appointmentId', ParseUUIDPipe) appointmentId: string,
    @Body(new ZodValidationPipe(downloadLinkSchema)) body: DownloadLinkDto,
  ) {
    const data = await this.prescriptions.createLink(
      patientId(request),
      appointmentId,
      body.format,
    );
    return {
      code: 'PRESCRIPTION_LINK_READY',
      message: 'Your prescription is ready to download',
      data,
    };
  }

  @Get('file')
  @Header('Cache-Control', 'no-store')
  @Header('X-Content-Type-Options', 'nosniff')
  async file(
    @Req() request: AuthRequest,
    @Param('appointmentId', ParseUUIDPipe) appointmentId: string,
    @Query(new ZodValidationPipe(downloadSchema)) link: DownloadDto,
  ) {
    const { data, name, type } = await this.prescriptions.download(
      patientId(request),
      appointmentId,
      link,
    );
    return new StreamableFile(data, {
      type,
      disposition: `attachment; filename="${name}"`,
      length: data.length,
    });
  }
}
