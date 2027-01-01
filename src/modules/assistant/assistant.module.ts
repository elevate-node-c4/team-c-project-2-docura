import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { AssistantController } from './assistant.controller';
import { AssistantService } from './assistant.service';
import { AssistantTools } from './assistant-tools.service';
import { AssistantProvider } from './assistant-provider';
@Module({
  imports: [AuthModule],
  controllers: [AssistantController],
  providers: [AssistantService, AssistantTools, AssistantProvider],
})
export class AssistantModule {}
