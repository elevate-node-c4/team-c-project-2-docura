
import { Injectable, type OnModuleInit } from '@nestjs/common';
import { EventBus } from '../../common/events/event-bus';
import { MailService, type MailMessage } from '../../mail/mail.module';
import {
  AuthEventNames,
  type VerificationCodeIssuedEvent,
} from './auth.events';
import { VerificationCodesService } from './verification-codes.service';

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
      verificationEmail(payload.email, payload.name, payload.code),
    );
  }
}

export function verificationEmail(
  to: string,
  name: string,
  code: string,
): MailMessage {
  const safeName = escapeHtml(name);

  return {
    to,
    subject: 'Your DOCURA verification code',
    text:
      `Hi ${name},\n\nYour DOCURA verification code is ${code}.\n` +
      `It expires in 3 minutes and can be used once.\n\n` +
      `If you didn't create a DOCURA account, you can ignore this email.`,
    html:
      `<p>Hi ${safeName},</p>` +
      `<p>Your DOCURA verification code is:</p>` +
      `<p style="font-size:28px;font-weight:bold;letter-spacing:8px">${escapeHtml(code)}</p>` +
      `<p>It expires in <strong>3 minutes</strong> and can be used once.</p>` +
      `<p>If you didn't create a DOCURA account, you can ignore this email.</p>`,
  };
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
