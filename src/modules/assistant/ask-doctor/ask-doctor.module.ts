import { Module } from '@nestjs/common';
import { AskDoctorController } from './ask-doctor.controller';
import { AskDoctorService } from './ask-doctor.service';
import { HealthCipher } from './health-cipher';
import { QuestionDeadlinesService } from './question-deadlines.service';

@Module({
  controllers: [AskDoctorController],
  providers: [AskDoctorService, HealthCipher, QuestionDeadlinesService],
  exports: [AskDoctorService],
})
export class AskDoctorModule {}
