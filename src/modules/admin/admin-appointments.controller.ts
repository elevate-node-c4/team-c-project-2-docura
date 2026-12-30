import {
  Controller,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBody, ApiConsumes, ApiHeader } from '@nestjs/swagger';
import { Public } from '../auth/auth.guards';
import { AppointmentLifecycleService } from '../booking/appointment-lifecycle.service';
import { PrescriptionErrors } from '../prescription/prescription.errors';
import { PrescriptionsService } from '../prescription/prescriptions.service';
import { ADMIN_KEY_HEADER, AdminKeyGuard } from './admin-key.guard';

const MAX_FILE_BYTES = 5 * 1024 * 1024;

/** For the clinic's back office, not for the app. @Public skips only the patient check. */
@Controller('api/admin/appointments/:appointmentId')
@Public()
@UseGuards(AdminKeyGuard)
@ApiHeader({ name: ADMIN_KEY_HEADER, required: true })
export class AdminAppointmentsController {
  constructor(
    private readonly prescriptions: PrescriptionsService,
    private readonly lifecycle: AppointmentLifecycleService,
  ) {}

  @Post('prescription')
  @UseInterceptors(
    FileInterceptor('file', { limits: { fileSize: MAX_FILE_BYTES, files: 1 } }),
  )
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      required: ['file'],
      properties: { file: { type: 'string', format: 'binary' } },
    },
  })
  async addPrescription(
    @Param('appointmentId', ParseUUIDPipe) appointmentId: string,
    @UploadedFile() file?: { buffer: Buffer },
  ) {
    if (!file) throw PrescriptionErrors.fileRequired();
    const data = await this.prescriptions.attach(appointmentId, file.buffer);
    return {
      code: 'PRESCRIPTION_ISSUED',
      message: 'The prescription was added',
      data,
    };
  }

  @Post('no-show')
  @HttpCode(200)
  async noShow(@Param('appointmentId', ParseUUIDPipe) appointmentId: string) {
    await this.lifecycle.recordNoShow(appointmentId);
    return {
      code: 'NO_SHOW_RECORDED',
      message: 'The appointment is a no-show',
      data: { appointmentId, status: 'no_show' },
    };
  }
}
