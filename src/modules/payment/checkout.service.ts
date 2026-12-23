import { Injectable, Logger } from '@nestjs/common';
import { and, eq, inArray, or } from 'drizzle-orm';
import { describeError } from '../../common/errors/describe-error';
import { createEvent } from '../../common/events/event-bus';
import { OutboxService } from '../../common/events/outbox';
import { type Database, InjectDb } from '../../database/database.module';
import { payments } from '../../database/schema';
import {
  AppointmentsService,
  doctorTitle,
} from '../booking/appointments.service';
import { cairoDateAndTime } from '../booking/cairo-time';
import { SlotHoldsService } from '../booking/slot-holds.service';
import type { CheckoutDto } from './checkout.dto';
import { formatEgp } from './money';
import { PaymentMethodsService } from './payment-methods.service';
import { PaymentProvider, type ProviderPayment } from './payment-provider';
import { PaymentErrors } from './payment.errors';
import { PaymentEventNames, type PaymentRefundedEvent } from './payment.events';

export type PaymentRow = typeof payments.$inferSelect;

/** Not finished: we don't know yet if the patient will be charged. */
const WAITING: PaymentRow['status'][] = ['processing', 'requires_action'];

/**
 * The Confirm button (BOOK-4). The steps:
 *
 *   1. Check the hold and save a payment row.            (database)
 *   2. Tell Stripe about the payment, then charge it.    (Stripe)
 *   3. Save the appointment, or free the slot.           (database)
 *
 * A database transaction is never open while we wait for Stripe. If the app stops
 * between two steps, the row from step 1 is still there, and PaymentReconciler finishes
 * the work. Every step can safely run twice.
 */
@Injectable()
export class CheckoutService {
  private readonly logger = new Logger(CheckoutService.name);

  constructor(
    @InjectDb() private readonly db: Database,
    private readonly provider: PaymentProvider,
    private readonly cards: PaymentMethodsService,
    private readonly holds: SlotHoldsService,
    private readonly appointments: AppointmentsService,
    private readonly outbox: OutboxService,
  ) {}

  async pay(userId: string, idempotencyKey: string, body: CheckoutDto) {
    // Confirm was tapped before: give the answer of that payment, don't charge again.
    const earlier = await this.findEarlier(userId, idempotencyKey, body.holdId);
    if (earlier) return this.refresh(earlier);

    const card = await this.chooseCard(userId, body);

    let payment: PaymentRow;
    try {
      payment = await this.start(userId, idempotencyKey, body);
    } catch (error) {
      // Two taps at the same moment: the other one was first, so give its answer.
      const first = await this.findEarlier(userId, idempotencyKey, body.holdId);
      if (first) return this.refresh(first);
      throw error; // for example HOLD_EXPIRED: nothing was charged
    }

    const providerRef = await this.register(payment, card);
    return this.askAndAnswer(payment, () =>
      this.provider.confirmPayment(providerRef),
    );
  }

  /** The app calls this after the bank's screen, or to ask again while it is processing. */
  async finish(userId: string, paymentId: string) {
    const [payment] = await this.db
      .select()
      .from(payments)
      .where(and(eq(payments.id, paymentId), eq(payments.userId, userId)));
    if (!payment) throw PaymentErrors.paymentNotFound();
    return this.refresh(payment);
  }

  /**
   * Stripe tells us that something happened to a payment. We only use its id and ask
   * Stripe for the latest state, so late, repeated or out-of-order webhooks do no harm.
   */
  async handleWebhook(body: Buffer, signature: string): Promise<void> {
    const providerRef = this.provider.readWebhook(body, signature);
    if (!providerRef) return;
    const [payment] = await this.db
      .select()
      .from(payments)
      .where(eq(payments.providerRef, providerRef));
    if (!payment || !WAITING.includes(payment.status)) return;
    await this.settle(payment, await this.provider.getPayment(providerRef));
  }

  /** Finishes a payment that was left in the middle. Called by PaymentReconciler. */
  async reconcile(payment: PaymentRow): Promise<void> {
    if (payment.status === 'refunding') return this.refund(payment);
    // The app stopped before Stripe knew about the payment: nothing was charged.
    if (!payment.providerRef) return this.fail(payment, 'not_started');

    let result = await this.provider.getPayment(payment.providerRef);
    const undecided =
      result.status === 'processing' || result.status === 'action_required';
    if (undecided && !(await this.holds.isRunning(payment.holdId))) {
      // The patient's time is over. Make sure the card can't be charged any more.
      result = await this.provider.cancelPayment(payment.providerRef);
    }
    await this.settle(payment, result);
  }

  /** A payment with the same key, or one for the same hold that did not fail. */
  private async findEarlier(userId: string, key: string, holdId: string) {
    const found = await this.db
      .select()
      .from(payments)
      .where(
        and(
          eq(payments.userId, userId),
          or(eq(payments.idempotencyKey, key), eq(payments.holdId, holdId)),
        ),
      );
    const sameKey = found.find((payment) => payment.idempotencyKey === key);
    if (sameKey && sameKey.holdId !== holdId) {
      throw PaymentErrors.idempotencyKeyReused();
    }
    return sameKey ?? found.find((payment) => payment.status !== 'failed');
  }

  private async chooseCard(userId: string, body: CheckoutDto) {
    if (!body.cardId) return { cardRef: body.paymentMethodId! }; // used once, not saved
    const card = await this.cards.cardForPayment(userId, body.cardId);
    return { cardRef: card.providerRef, customerRef: card.customerRef };
  }

  /** Step 1. The hold must still be running, and its locked fee is what we charge. */
  private start(userId: string, idempotencyKey: string, body: CheckoutDto) {
    return this.db.transaction(async (tx) => {
      const hold = await this.holds.lockForCheckout(tx, userId, body.holdId);
      await this.holds.keepWhileCharging(tx, hold.id);
      const [payment] = await tx
        .insert(payments)
        .values({
          userId,
          holdId: hold.id,
          idempotencyKey,
          cardId: body.cardId,
          amountPiastres: hold.feePiastres,
        })
        .returning();
      return payment;
    });
  }

  /** Step 2, first half: gets Stripe's id for the payment and saves it. No money moves. */
  private async register(
    payment: PaymentRow,
    card: { cardRef: string; customerRef?: string },
  ): Promise<string> {
    let providerRef: string | null;
    try {
      providerRef = await this.provider.createPayment({
        paymentId: payment.id,
        amountPiastres: payment.amountPiastres,
        ...card,
      });
    } catch (error) {
      await this.fail(payment, 'provider_unavailable');
      throw error;
    }
    if (!providerRef) {
      await this.fail(payment, 'not_accepted');
      throw PaymentErrors.declined();
    }

    const [saved] = await this.db
      .update(payments)
      .set({ providerRef })
      .where(
        and(eq(payments.id, payment.id), eq(payments.status, 'processing')),
      )
      .returning();
    // Stripe was so slow that the reconciler already gave up on this payment.
    if (!saved) throw PaymentErrors.declined();
    payment.providerRef = providerRef;
    return providerRef;
  }

  /** The answer for a payment that already exists, with the latest news from Stripe. */
  private refresh(payment: PaymentRow) {
    const { providerRef } = payment;
    if (!providerRef || !WAITING.includes(payment.status)) {
      return this.answer(payment.id);
    }
    return this.askAndAnswer(payment, () =>
      this.provider.getPayment(providerRef),
    );
  }

  private async askAndAnswer(
    payment: PaymentRow,
    askProvider: () => Promise<ProviderPayment>,
  ) {
    let clientSecret: string | undefined;
    try {
      const result = await askProvider();
      await this.settle(payment, result);
      clientSecret = result.clientSecret;
    } catch (error) {
      // We don't know if the card was charged, or we could not save the booking.
      // Say "processing"; PaymentReconciler finds out and finishes it.
      this.logger.error(
        `Payment ${payment.id} is not finished: ${describeError(error)}`,
      );
    }
    return this.answer(payment.id, clientSecret);
  }

  /** Step 3: saves what Stripe said. */
  private async settle(
    payment: PaymentRow,
    result: ProviderPayment,
  ): Promise<void> {
    switch (result.status) {
      case 'paid':
        return this.book(payment, result);

      case 'not_paid': {
        await this.holds.release(payment.userId, payment.holdId);
        // Close it at Stripe too, so the phone can't pay it later with another card.
        const last = await this.provider.cancelPayment(payment.providerRef!);
        if (last.status === 'paid') return this.book(payment, last);
        return this.fail(payment, result.declineCode);
      }

      case 'action_required':
        await this.holds.extendForThreeDS(payment.userId, payment.holdId);
        await this.db
          .update(payments)
          .set({ status: 'requires_action' })
          .where(
            and(eq(payments.id, payment.id), eq(payments.status, 'processing')),
          );
        return;

      case 'processing':
        return;
    }
  }

  /** Paid: saves the appointment, or gives the money back if the slot is gone. */
  private async book(
    payment: PaymentRow,
    { card }: ProviderPayment,
  ): Promise<void> {
    const mustRefund = await this.db.transaction(async (tx) => {
      // The answer from Stripe, the webhook and the reconciler can come together.
      // The first one locks the row and books; the others find it finished.
      const [current] = await tx
        .select()
        .from(payments)
        .where(eq(payments.id, payment.id))
        .for('update');
      if (!WAITING.includes(current.status)) return false;

      const appointmentId = await this.appointments.book(tx, {
        userId: payment.userId,
        holdId: payment.holdId,
        paymentId: payment.id,
      });
      await tx
        .update(payments)
        .set({
          status: appointmentId ? 'succeeded' : 'refunding',
          appointmentId,
          cardBrand: card?.brand,
          cardLast4: card?.last4,
        })
        .where(eq(payments.id, payment.id));
      return !appointmentId;
    });

    if (!mustRefund) return;
    try {
      await this.refund(payment);
    } catch {
      this.logger.error(`Refund of payment ${payment.id} will be tried again`);
    }
  }

  private async refund(payment: PaymentRow): Promise<void> {
    await this.provider.refundPayment(payment.providerRef!, payment.id);
    await this.db.transaction(async (tx) => {
      const [refunded] = await tx
        .update(payments)
        .set({ status: 'refunded' })
        .where(
          and(eq(payments.id, payment.id), eq(payments.status, 'refunding')),
        )
        .returning();
      if (!refunded) return; // someone else finished it
      const event: PaymentRefundedEvent = createEvent(
        PaymentEventNames.refunded,
        {
          paymentId: payment.id,
          userId: payment.userId,
          amountPiastres: payment.amountPiastres,
        },
      );
      await this.outbox.add(tx, event);
    });
  }

  /** Not charged: frees the slot for other patients at once. */
  private async fail(payment: PaymentRow, reason?: string): Promise<void> {
    await this.holds.release(payment.userId, payment.holdId);
    await this.db
      .update(payments)
      .set({ status: 'failed', failureCode: reason })
      .where(
        and(eq(payments.id, payment.id), inArray(payments.status, WAITING)),
      );
  }

  /** What the app shows: the Done screen, the bank's screen, or the Failed screen. */
  private async answer(paymentId: string, clientSecret?: string) {
    const [payment] = await this.db
      .select()
      .from(payments)
      .where(eq(payments.id, paymentId));

    if (payment.status === 'failed') throw PaymentErrors.declined();
    if (payment.status === 'refunding' || payment.status === 'refunded') {
      throw PaymentErrors.refunded();
    }
    if (payment.status === 'succeeded') {
      return {
        code: 'APPOINTMENT_BOOKED',
        message: 'Your appointment has been booked successfully',
        data: await this.doneScreen(payment),
      };
    }
    if (payment.status === 'requires_action' && clientSecret) {
      return {
        code: 'PAYMENT_ACTION_REQUIRED',
        message: 'Your bank asks you to confirm this payment',
        data: { paymentId, clientSecret },
      };
    }
    return {
      code: 'PAYMENT_PROCESSING',
      message: 'We are checking your payment. Please wait a moment',
      data: { paymentId },
    };
  }

  private async doneScreen(payment: PaymentRow) {
    const { patient, ...appointment } = await this.appointments.details(
      payment.appointmentId!,
    );
    const when = cairoDateAndTime(appointment.startsAt);
    return {
      paymentId: payment.id,
      appointment,
      summary: `On ${when} with ${doctorTitle(appointment.doctor.name)}`,
      reminder:
        'We will remind you. Please arrive 15 minutes before the appointment.',
      receipt: {
        currency: 'EGP',
        totalPiastres: payment.amountPiastres,
        total: formatEgp(payment.amountPiastres),
        card: { brand: payment.cardBrand, last4: payment.cardLast4 },
      },
    };
  }
}
