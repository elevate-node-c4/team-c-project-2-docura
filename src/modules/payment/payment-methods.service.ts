import { Injectable, Logger } from '@nestjs/common';
import { and, desc, eq, isNull } from 'drizzle-orm';
import { type Database, InjectDb } from '../../database/database.module';
import { paymentCards, paymentCustomers } from '../../database/schema';
import { SlotHoldsService } from '../booking/slot-holds.service';
import { formatExpiry, isExpired } from './card-expiry';
import { CardProvider } from './card-provider';
import type { AddCardDto, EditCardDto } from './payment-methods.dto';
import { PaymentErrors } from './payment.errors';

type CardRow = typeof paymentCards.$inferSelect;

/** Everything on the Payment Method and Add New Card screens (BOOK-3). */
@Injectable()
export class PaymentMethodsService {
  private readonly logger = new Logger(PaymentMethodsService.name);

  constructor(
    @InjectDb() private readonly db: Database,
    private readonly provider: CardProvider,
    private readonly holds: SlotHoldsService,
  ) {}

  /**
   * The user's saved cards, newest first. The newest card that has not expired is
   * chosen for them (`selectedCardId`). Expired cards are listed but can't be chosen.
   */
  async list(userId: string) {
    const rows = await this.db
      .select()
      .from(paymentCards)
      .where(
        and(eq(paymentCards.userId, userId), isNull(paymentCards.deletedAt)),
      )
      .orderBy(desc(paymentCards.createdAt), desc(paymentCards.id));

    const cards = rows.map(toCardView);
    const selected = cards.find((card) => !card.expired);
    return { cards, selectedCardId: selected?.id ?? null };
  }

  /** "Add New Card" with "Save Card" ticked. Without the tick, the app doesn't call this. */
  async add(userId: string, body: AddCardDto) {
    // A double tap sends the same card twice: give back the one already saved.
    const alreadySaved = await this.findByRef(userId, body.paymentMethodId);
    if (alreadySaved) return toCardView(alreadySaved);

    const customerRef = await this.customerFor(userId);
    const card = await this.provider.attachCard(
      body.paymentMethodId,
      customerRef,
      body.holderName,
    );
    if (isExpired(card.expiryMonth, card.expiryYear)) {
      await this.provider.detachCard(card.ref);
      throw PaymentErrors.cardExpired();
    }

    const [saved] = await this.db
      .insert(paymentCards)
      .values({
        userId,
        providerRef: card.ref,
        brand: card.brand,
        last4: card.last4,
        holderName: body.holderName,
        expiryMonth: card.expiryMonth,
        expiryYear: card.expiryYear,
      })
      .onConflictDoNothing({ target: paymentCards.providerRef })
      .returning();
    if (saved) return toCardView(saved);

    // Two taps at the same moment: the other request saved this card first.
    const winner = await this.findByRef(userId, card.ref);
    if (!winner) throw PaymentErrors.cardNotAccepted();
    return toCardView(winner);
  }

  /** Changes only the cardholder's name and the expiry date. */
  async edit(userId: string, cardId: string, changes: EditCardDto) {
    const card = await this.findOwn(userId, cardId);

    await this.provider.updateCard(card.providerRef, {
      holderName: changes.holderName,
      expiryMonth: changes.expiry?.month,
      expiryYear: changes.expiry?.year,
    });

    const [updated] = await this.db
      .update(paymentCards)
      .set({
        holderName: changes.holderName ?? card.holderName,
        expiryMonth: changes.expiry?.month ?? card.expiryMonth,
        expiryYear: changes.expiry?.year ?? card.expiryYear,
      })
      .where(and(eq(paymentCards.id, card.id), isNull(paymentCards.deletedAt)))
      .returning();
    // Deleted from another device while we were talking to Stripe.
    if (!updated) throw PaymentErrors.cardNotFound();
    return toCardView(updated);
  }

  /** Hides the card from the app. The row stays, so past payments can still show it. */
  async remove(userId: string, cardId: string): Promise<void> {
    // Only one of two deletes at the same moment finds the card not yet deleted.
    const [card] = await this.db
      .update(paymentCards)
      .set({ deletedAt: new Date() })
      .where(
        and(
          eq(paymentCards.id, cardId),
          eq(paymentCards.userId, userId),
          isNull(paymentCards.deletedAt),
        ),
      )
      .returning();
    if (!card) throw PaymentErrors.cardNotFound();

    try {
      await this.provider.detachCard(card.providerRef);
    } catch {
      // The card is already gone from the app and can't be chosen. It only stays
      // on the Stripe customer, unused. Log our id only, never card details.
      this.logger.warn(
        `Card ${card.id} was deleted but is still attached at the payment provider`,
      );
    }
  }

  /**
   * Booking Price and Total on the Payment Method screen. They come from the fee
   * locked on the hold (BOOK-2), never from the app.
   */
  async priceSummary(userId: string, holdId: string) {
    const hold = await this.holds.read(userId, holdId); // 404 or 409 if not usable
    const total = hold.feePiastres; // Today Total = Booking Price (BR-12)

    return {
      holdId: hold.id,
      expiresAt: hold.expiresAt,
      currency: 'EGP',
      bookingPricePiastres: hold.feePiastres,
      totalPiastres: total,
      bookingPrice: formatEgp(hold.feePiastres),
      total: formatEgp(total),
    };
  }

  /**
   * For BOOK-4 checkout: the user's own card, refused if it has expired.
   * Returns the ids Stripe needs to charge it.
   */
  async cardForPayment(userId: string, cardId: string) {
    const card = await this.findOwn(userId, cardId);
    if (isExpired(card.expiryMonth, card.expiryYear)) {
      throw PaymentErrors.cardExpired();
    }
    const customerRef = await this.customerFor(userId);
    return {
      cardId: card.id,
      providerRef: card.providerRef,
      customerRef,
      brand: card.brand,
      last4: card.last4,
    };
  }

  private async findOwn(userId: string, cardId: string): Promise<CardRow> {
    const [card] = await this.db
      .select()
      .from(paymentCards)
      .where(
        and(
          eq(paymentCards.id, cardId),
          eq(paymentCards.userId, userId),
          isNull(paymentCards.deletedAt),
        ),
      );
    // Also for another user's card: 404, so we never say it exists.
    if (!card) throw PaymentErrors.cardNotFound();
    return card;
  }

  private async findByRef(userId: string, providerRef: string) {
    const [card] = await this.db
      .select()
      .from(paymentCards)
      .where(
        and(
          eq(paymentCards.providerRef, providerRef),
          eq(paymentCards.userId, userId),
          isNull(paymentCards.deletedAt),
        ),
      );
    return card;
  }

  /** The user's customer at Stripe, made the first time they save a card. */
  private async customerFor(userId: string): Promise<string> {
    const saved = await this.findCustomer(userId);
    if (saved) return saved;

    const providerRef = await this.provider.createCustomer(userId);
    await this.db
      .insert(paymentCustomers)
      .values({ userId, providerRef })
      .onConflictDoNothing();
    // Read it back: if two requests raced, both use the one that was saved.
    return (await this.findCustomer(userId)) ?? providerRef;
  }

  private async findCustomer(userId: string) {
    const [customer] = await this.db
      .select({ providerRef: paymentCustomers.providerRef })
      .from(paymentCustomers)
      .where(eq(paymentCustomers.userId, userId));
    return customer?.providerRef;
  }
}

/** What the app gets for a card: never the card number, only the last 4 digits. */
function toCardView(card: CardRow) {
  return {
    id: card.id,
    brand: card.brand,
    last4: card.last4,
    maskedNumber: `**** **** **** ${card.last4}`,
    holderName: card.holderName,
    expiry: formatExpiry(card.expiryMonth, card.expiryYear),
    expiryMonth: card.expiryMonth,
    expiryYear: card.expiryYear,
    expired: isExpired(card.expiryMonth, card.expiryYear),
  };
}

/** 20000 piasters → "200.00". Whole numbers only, no floating-point money. */
function formatEgp(piastres: number): string {
  const pounds = Math.floor(piastres / 100);
  const rest = String(piastres % 100).padStart(2, '0');
  return `${pounds}.${rest}`;
}
