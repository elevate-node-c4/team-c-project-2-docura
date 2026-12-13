import { Injectable, type OnModuleInit } from '@nestjs/common';
import { EventBus } from '../../common/events/event-bus';
import { renderMailTemplate } from '../../mail/mail-templates';
import { MailService, type MailMessage } from '../../mail/mail.module';
import {
  AuthEventNames,
  type VerificationCodeIssuedEvent,
} from './auth.events';
import {
  CODE_TTL_SECONDS,
  VerificationCodesService,
} from './verification-codes.service';

@Injectable()
export class VerificationEmailConsumer implements OnModuleInit {
  constructor(
    private readonly events: EventBus,
    private readonly mail: MailService,
    private readonly codes: VerificationCodesService,
  ) {}

  onModuleInit(): void {
    this.events.subscribe<VerificationCodeIssuedEvent>(
      AuthEventNames.verificationCodeIssued,
      VerificationEmailConsumer.name,
      (event) => this.handle(event),
      { maxAttempts: 4, baseDelayMs: 2_000 },
    );
  }

  async handle({ payload }: VerificationCodeIssuedEvent): Promise<void> {
    if (payload.purpose !== 'email_verification') return;

    if (!(await this.codes.isLive(payload.codeId))) return;

    await this.mail.send(
      await verificationEmail(payload.email, payload.name, payload.code),
    );
  }
}

export async function verificationEmail(
  to: string,
  name: string,
  code: string,
): Promise<MailMessage> {
  const values = {
    name,
    code,
    expiresInMinutes: CODE_TTL_SECONDS / 60,
    year: new Date().getFullYear(),
  };
  const [html, text] = await Promise.all([
    renderMailTemplate('verification-code.html', values),
    renderMailTemplate('verification-code.txt', values),
  ]);
  return { to, subject: 'Your DOCURA verification code', html, text };
}
