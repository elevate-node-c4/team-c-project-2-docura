import {
  Body,
  Controller,
  Get,
  Header,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiHeader } from '@nestjs/swagger';
import { ZodValidationPipe } from '../../common/pipes/zod.pipe';
import {
  type AnswerDto,
  answerSchema,
  type WaitingQuestionsDto,
  waitingQuestionsSchema,
} from '../assistant/ask-doctor/ask-doctor.dto';
import { AskDoctorService } from '../assistant/ask-doctor/ask-doctor.service';
import { Public } from '../auth/auth.guards';
import { ADMIN_KEY_HEADER, AdminKeyGuard } from './admin-key.guard';

/** Where the doctors read and answer the anonymous questions (ENG-2). */
@Controller('api/admin/questions')
@Public()
@UseGuards(AdminKeyGuard)
@ApiHeader({ name: ADMIN_KEY_HEADER, required: true })
export class AdminQuestionsController {
  constructor(private readonly askDoctor: AskDoctorService) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  async waiting(
    @Query(new ZodValidationPipe(waitingQuestionsSchema))
    query: WaitingQuestionsDto,
  ) {
    const data = await this.askDoctor.waiting(query);
    return {
      code: 'WAITING_QUESTIONS',
      message: 'The questions that wait for an answer',
      data,
    };
  }

  @Post(':questionId/answer')
  async answer(
    @Param('questionId', ParseUUIDPipe) questionId: string,
    @Body(new ZodValidationPipe(answerSchema)) { answer }: AnswerDto,
  ) {
    const data = await this.askDoctor.answer(questionId, answer);
    return {
      code: 'QUESTION_ANSWERED',
      message: 'The answer was sent to the patient',
      data,
    };
  }
}
