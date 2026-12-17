import { Injectable, type OnModuleInit } from '@nestjs/common';
import { EventBus } from '../../common/events/event-bus';
import { renderMailTemplate } from '../../mail/mail-templates';
import { MailService, type MailMessage } from '../../mail/mail.module';
import {
  AuthEventNames,
  type PasswordChangedEvent,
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
      (event) => this.handleCodeIssued(event),
      { maxAttempts: 4, baseDelayMs: 2_000 },
    );

    this.events.subscribe<PasswordChangedEvent>(
      AuthEventNames.passwordChanged,
      `${VerificationEmailConsumer.name}.passwordChanged`,
      (event) => this.handlePasswordChanged(event),
      { maxAttempts: 4, baseDelayMs: 2_000 },
    );
  }

  async handleCodeIssued({
    payload,
  }: VerificationCodeIssuedEvent): Promise<void> {
    // A newer code replaced this one (or it was used): don't send a dead code.
    if (!(await this.codes.isLive(payload.codeId))) return;

    const build =
      payload.purpose === 'password_reset'
        ? passwordResetEmail
        : verificationEmail;
    await this.mail.send(
      await build(payload.email, payload.name, payload.code),
    );
  }

  async handlePasswordChanged({
    payload,
  }: PasswordChangedEvent): Promise<void> {
    await this.mail.send(
      await passwordChangedEmail(
        payload.email,
        payload.name,
        payload.changedAt,
      ),
    );
  }
}

async function render(
  template: string,
  values: Record<string, string | number>,
): Promise<{ html: string; text: string }> {
  const [html, text] = await Promise.all([
    renderMailTemplate(`${template}.html`, values),
    renderMailTemplate(`${template}.txt`, values),
  ]);
  return { html, text };
}

const codeValues = (name: string, code: string) => ({
  name,
  code,
  expiresInMinutes: CODE_TTL_SECONDS / 60,
  year: new Date().getFullYear(),
});

export async function verificationEmail(
  to: string,
  name: string,
  code: string,
): Promise<MailMessage> {
  const body = await render('verification-code', codeValues(name, code));
  return { to, subject: 'Your DOCURA verification code', ...body };
}

export async function passwordResetEmail(
  to: string,
  name: string,
  code: string,
): Promise<MailMessage> {
  const body = await render('password-reset-code', codeValues(name, code));
  return { to, subject: 'Reset your DOCURA password', ...body };
}

export async function passwordChangedEmail(
  to: string,
  name: string,
  changedAt: string,
): Promise<MailMessage> {
  const body = await render('password-changed', {
    name,
    changedAt: formatCairoTime(changedAt),
    year: new Date().getFullYear(),
  });
  return { to, subject: 'Your DOCURA password was changed', ...body };
}

/** For example "13 Dec 2026, 14:05 (Cairo time)". DOCURA's patients are in Egypt. */
function formatCairoTime(iso: string): string {
  const when = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Africa/Cairo',
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(new Date(iso));
  return `${when} (Cairo time)`;
}
