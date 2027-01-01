import { Body, Controller, Post, Req, Res } from '@nestjs/common';
import type { Response } from 'express';
import { setImmediate as nextTick } from 'node:timers/promises';
import { z } from 'zod';
import { ZodValidationPipe } from '../../common/pipes/zod.pipe';
import { GuestAllowed, type AuthRequest } from '../auth/auth.guards';
import { AssistantService } from './assistant.service';
import { copy } from './guidance';

const input = z.strictObject({
  message: z.string().trim().min(1).max(1000),
  conversationId: z.uuid().optional(),
});
@Controller('api/assistant')
export class AssistantController {
  constructor(private readonly assistant: AssistantService) {}
  @GuestAllowed()
  @Post('messages')
  async send(
    @Req() request: AuthRequest,
    @Body(new ZodValidationPipe(input)) body: z.output<typeof input>,
    @Res() res: Response,
  ) {
    const turn = await this.assistant.prepare(request, body);
    res.status(200).set({
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-store, no-transform',
      'X-Accel-Buffering': 'no',
    });
    const emit = (event: string, data: unknown) => {
      if (!res.destroyed)
        res.write(
          'event: ' + event + '\ndata: ' + JSON.stringify(data) + '\n\n',
        );
    };
    emit('start', { conversationId: turn.id, disclaimer: turn.disclaimer });
    try {
      const { text: remaining, ...result } = await turn.respond((text) =>
        emit('delta', { text }),
      );
      for (const chunk of remaining.match(/(?:\S+\s*|\s+){1,5}/gu) ?? []) {
        if (res.destroyed) return;
        emit('delta', { text: chunk });
        await nextTick();
      }
      emit('done', result);
    } catch {
      if (!turn.emergency) emit('delta', { text: copy.retry[turn.language] });
      emit('done', { code: turn.emergency ? 'urgent' : 'retry' });
    } finally {
      res.end();
    }
  }
}
