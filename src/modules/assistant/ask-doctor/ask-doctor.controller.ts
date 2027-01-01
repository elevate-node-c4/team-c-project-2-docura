import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import { ZodValidationPipe } from '../../../common/pipes/zod.pipe';
import type { AuthRequest } from '../../auth/auth.guards';
import { patientId } from '../../auth/patient-id';
import {
  type AskDoctorDto,
  askDoctorSchema,
  type MyQuestionsDto,
  myQuestionsSchema,
} from './ask-doctor.dto';
import { AskDoctorService } from './ask-doctor.service';

/** Ask a Doctor (ENG-2). A guest gets 401 with the sign-in and sign-up actions. */
@Controller('api/ask-doctor/questions')
export class AskDoctorController {
  constructor(private readonly askDoctor: AskDoctorService) {}

  @Post()
  @Header('Cache-Control', 'no-store')
  ask(
    @Req() request: AuthRequest,
    @Body(new ZodValidationPipe(askDoctorSchema)) body: AskDoctorDto,
  ) {
    return this.askDoctor.ask(patientId(request), body);
  }

  @Get()
  @Header('Cache-Control', 'no-store')
  list(
    @Req() request: AuthRequest,
    @Query(new ZodValidationPipe(myQuestionsSchema)) query: MyQuestionsDto,
  ) {
    return this.askDoctor.list(patientId(request), query);
  }

  @Get(':questionId')
  @Header('Cache-Control', 'no-store')
  one(
    @Req() request: AuthRequest,
    @Param('questionId', ParseUUIDPipe) questionId: string,
  ) {
    return this.askDoctor.one(patientId(request), questionId);
  }

  @Delete(':questionId')
  delete(
    @Req() request: AuthRequest,
    @Param('questionId', ParseUUIDPipe) questionId: string,
  ) {
    return this.askDoctor.delete(patientId(request), questionId);
  }
}
