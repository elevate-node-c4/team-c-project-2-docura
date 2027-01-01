import { HttpException, Injectable } from '@nestjs/common';
import { AuthErrors } from '../auth/auth.errors';
import type { AuthRequest } from '../auth/auth.guards';
import {
  GuestHistoryService,
  type HistoryOwner,
} from '../auth/guest-history.service';
import { GuestAiQuotaService } from '../auth/guest-ai-quota.service';
import { CAIRO } from '../booking/cairo-time';
import { AssistantProvider, CapacityError } from './assistant-provider';
import { AssistantTools } from './assistant-tools.service';
import { copy, introduction, offline } from './guidance';
import { minor, redact, restricted, urgent } from './safety';

interface Reply {
  code: keyof typeof copy | 'guidance';
  text: string;
  action?: object;
  listings?: Awaited<ReturnType<AssistantTools['listings']>>;
}

@Injectable()
export class AssistantService {
  constructor(
    private readonly history: GuestHistoryService,
    private readonly quota: GuestAiQuotaService,
    private readonly provider: AssistantProvider,
    private readonly tools: AssistantTools,
  ) {}
  async prepare(
    request: AuthRequest,
    input: { message: string; conversationId?: string },
  ) {
    const guest = request.guest;
    const owner: HistoryOwner | undefined = request.user?.emailVerified
      ? { userId: request.user.userId }
      : guest
        ? { guestId: guest.id }
        : undefined;
    if (!owner) throw AuthErrors.unauthenticated();
    const message = redact(input.message);
    const language = /[\u0621-\u064a]/.test(message) ? 1 : 0;
    const disclaimer = copy.disclaimer[language];
    const previous = input.conversationId
      ? await this.history.readConversation(owner, input.conversationId)
      : undefined;
    if (input.conversationId && !previous)
      throw AuthErrors.conversationNotFound();
    const prior = (previous?.messages ?? [])
      .filter((m) => m.role === 'user')
      .map((m) => m.content);
    const caution = minor(message) || prior.some(minor);
    const emergency = urgent(input.message, prior);
    if (!emergency) {
      try {
        if ('userId' in owner) await this.quota.reservePatient(owner.userId);
        else if (guest) await this.quota.reserveMessage(guest);
      } catch (error) {
        const limit =
          error instanceof HttpException && error.getStatus() === 429;
        throw new HttpException(
          {
            statusCode: limit ? 429 : 503,
            code: limit ? 'AI_LIMIT_REACHED' : 'AI_UNAVAILABLE',
            message: copy[limit ? 'limit' : 'retry'][language],
            disclaimer,
          },
          limit ? 429 : 503,
        );
      }
    }
    const id = previous?.id ?? (await this.history.openConversation(owner));
    const respond = async (onText: (text: string) => void) => {
      let prefix = '';
      const startReply = (text: string) => {
        prefix = text;
        onText(text);
      };
      let reply: Reply;
      try {
        reply = await this.answer(
          owner,
          message,
          prior.slice(-5),
          language,
          emergency,
          startReply,
        );
      } catch (error) {
        const code = error instanceof CapacityError ? 'capacity' : 'retry';
        reply = { code, text: prefix + copy[code][language] };
      }
      if (caution && !reply.text.includes(copy.minor[language]))
        reply.text += ' ' + copy.minor[language];
      const stored = await this.history.appendMessages(owner, id, [
        { role: 'user', content: message },
        { role: 'assistant', content: reply.text + '\n' + disclaimer },
      ]);
      if (!stored) throw AuthErrors.conversationNotFound();
      return { ...reply, text: reply.text.slice(prefix.length) };
    };
    return { id, disclaimer, respond, language, emergency };
  }
  private async answer(
    owner: HistoryOwner,
    message: string,
    prior: string[],
    lang: number,
    emergency: boolean,
    startReply: (text: string) => void,
  ): Promise<Reply> {
    const simple = (code: keyof typeof copy, screen?: string): Reply => ({
      code,
      text: copy[code][lang],
      action: screen ? { screen } : undefined,
    });
    if (emergency) {
      startReply(copy.urgent[lang]);
      return simple('urgent');
    }
    const blocked = restricted(message);
    if (blocked) return simple(blocked);
    const fields = await this.tools.specialties();
    const context = [...prior, message].map((t) => redact(t).slice(0, 1000));
    const plan =
      (await this.provider.classify(
        context,
        fields.map((s) => s.name),
      )) ?? offline(message, prior);
    if (plan.intent === 'urgent') startReply(copy.urgent[lang]);
    const ar = lang === 1;
    const when = (date: Date) =>
      date.toLocaleString(ar ? 'ar-EG' : 'en-GB', {
        timeZone: CAIRO,
        dateStyle: 'medium',
        timeStyle: 'short',
      });
    const render = async (): Promise<Reply> => {
      switch (plan.intent) {
        case 'appointments': {
          if (!('userId' in owner)) return simple('login', 'SignIn');
          const rows = await this.tools.upcoming(owner.userId);
          if (!rows.length) return simple('empty', 'MyBookings');
          return {
            ...simple('appointments', 'MyBookings'),
            text: [
              copy.appointments[lang],
              ...rows.map((r) =>
                [when(r.startsAt), r.doctor, r.clinic].join(' • '),
              ),
            ].join('\n'),
          };
        }
        case 'cancel':
        case 'reschedule':
          return simple(
            plan.intent,
            'userId' in owner ? 'MyBookings' : 'SignIn',
          );
        case 'book':
          return simple('book', 'SearchResults');
        case 'catalog':
        case 'guidance': {
          const field = fields.find(
            (s) => s.name.toLowerCase() === plan.specialty?.toLowerCase(),
          );
          if (plan.specialty && !field)
            return simple('missing', 'SearchResults');
          if (!field && plan.intent === 'guidance') return simple('clarify');
          if (
            plan.doctor &&
            !context.some((t) =>
              t.toLowerCase().includes(plan.doctor!.toLowerCase()),
            )
          )
            return simple('missing', 'SearchResults');
          const intro = field ? introduction(field.name, lang) : '';
          if (intro) startReply(intro);
          const listings = await this.tools.listings(
            field?.id,
            plan.doctor ?? undefined,
          );
          const action = {
            screen: 'SearchResults',
            specialtyId: field?.id,
            path:
              '/api/catalog/doctors' +
              (field ? '?specialtyId=' + field.id : ''),
          };
          let text =
            intro + copy[listings.length ? 'catalog' : 'missing'][lang];
          for (const r of listings)
            text +=
              '\n' +
              [
                r.doctor,
                r.clinic,
                (r.feePiastres / 100).toFixed(2) + (ar ? ' جنيه' : ' EGP'),
                r.startsAt
                  ? when(r.startsAt) + (ar ? ' بتوقيت القاهرة' : ' Cairo')
                  : ar
                    ? 'لا يوجد ميعاد متاح'
                    : 'No open slots',
              ].join(' • ');
          return { code: plan.intent, text, action, listings };
        }
        default:
          return simple(plan.intent);
      }
    };
    const reply = await render();
    if (plan.minor) reply.text += ' ' + copy.minor[lang];
    return reply;
  }
}
