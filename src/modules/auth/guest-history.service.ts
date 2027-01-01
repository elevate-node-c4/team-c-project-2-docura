import { ConfigService } from '@nestjs/config';
import {
  createCipheriv,
  createDecipheriv,
  randomBytes,
  hkdfSync,
} from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { and, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import {
  type Database,
  type DbOrTx,
  InjectDb,
} from '../../database/database.module';
import {
  aiConversations,
  type ConversationMessage,
  guestPromotionOutbox,
  recentSearches,
} from '../../database/schema';
import { GuestSessionsService } from './guest-sessions.service';

export type HistoryOwner = { userId: string } | { guestId: string };
const SEARCH_HISTORY_LIMIT = 20;

@Injectable()
export class GuestHistoryService {
  constructor(
    @InjectDb() private readonly db: Database,
    private readonly guests: GuestSessionsService,
    private readonly config: ConfigService,
  ) {}

  async rememberSearch(owner: HistoryOwner, input: string) {
    const term = input.trim().replace(/\s+/g, ' ');
    if (!term) return;

    await this.withSearchWrite(owner, async (db) => {
      const ownerColumn =
        'guestId' in owner ? recentSearches.guestId : recentSearches.userId;
      await db
        .insert(recentSearches)
        .values({
          ...owner,
          term,
          normalizedTerm: term.normalize('NFKC').toLowerCase(),
          searchedAt: sql`clock_timestamp()`,
        })
        .onConflictDoUpdate({
          target: [ownerColumn, recentSearches.normalizedTerm],
          set: { term, searchedAt: sql`clock_timestamp()` },
        });
      await this.pruneSearches(db, owner);
    });
  }

  readSearches(owner: HistoryOwner) {
    return this.withOwner(owner, (db) => this.searchList(db, owner));
  }

  async deleteSearches(owner: HistoryOwner, id?: string): Promise<void> {
    await this.withSearchWrite(owner, async (db) => {
      const [removed] = await db
        .delete(recentSearches)
        .where(
          and(
            this.searchOwner(owner),
            id ? eq(recentSearches.id, id) : undefined,
          ),
        )
        .returning({ normalizedTerm: recentSearches.normalizedTerm });
      if ('guestId' in owner || (id && !removed)) return;

      // Clear the same searches from pending transfers so a later import cannot restore them.
      const pendingGuests = db
        .select({ id: guestPromotionOutbox.guestId })
        .from(guestPromotionOutbox)
        .where(
          and(
            eq(guestPromotionOutbox.userId, owner.userId),
            isNull(guestPromotionOutbox.processedAt),
          ),
        );
      await db
        .delete(recentSearches)
        .where(
          and(
            inArray(recentSearches.guestId, pendingGuests),
            id
              ? eq(recentSearches.normalizedTerm, removed.normalizedTerm)
              : undefined,
          ),
        );
    });
  }

  // Bind each ciphertext to the conversation so AUTH-5 can change owners without re-encryption.
  private messageKey(id: string) {
    return Buffer.from(
      hkdfSync(
        'sha256',
        this.config.get<string>('AI_HISTORY_SECRET') ||
          this.config.getOrThrow<string>('CODE_HASH_SECRET'),
        id,
        'docura/assistant/v1',
        32,
      ),
    );
  }
  private seal(id: string, message: ConversationMessage) {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.messageKey(id), iv);
    cipher.setAAD(Buffer.from(message.role));
    const data = Buffer.concat([
      cipher.update(message.content, 'utf8'),
      cipher.final(),
    ]);
    return {
      ...message,
      content:
        'enc:v1:' +
        Buffer.concat([iv, cipher.getAuthTag(), data]).toString('base64'),
    };
  }
  private unseal(id: string, message: ConversationMessage) {
    if (!message.content.startsWith('enc:v1:')) return message;
    const data = Buffer.from(message.content.slice(7), 'base64');
    const cipher = createDecipheriv(
      'aes-256-gcm',
      this.messageKey(id),
      data.subarray(0, 12),
    );
    cipher.setAAD(Buffer.from(message.role));
    cipher.setAuthTag(data.subarray(12, 28));
    return {
      ...message,
      content: Buffer.concat([
        cipher.update(data.subarray(28)),
        cipher.final(),
      ]).toString('utf8'),
    };
  }
  async openConversation(owner: HistoryOwner) {
    return this.withOwner(owner, async (db) => {
      const [conversation] = await db
        .insert(aiConversations)
        .values({ ...owner, messages: [] })
        .returning({ id: aiConversations.id });
      return conversation.id;
    });
  }

  async appendMessages(
    owner: HistoryOwner,
    conversationId: string,
    messages: ConversationMessage[],
  ): Promise<boolean> {
    return this.withOwner(owner, async (db) => {
      const updated = await db
        .update(aiConversations)
        .set({
          messages: sql`${aiConversations.messages} || ${JSON.stringify(messages.map((m) => this.seal(conversationId, m)))}::jsonb`,
          updatedAt: sql`now()`,
        })
        .where(
          and(
            eq(aiConversations.id, conversationId),
            this.conversationOwner(owner),
          ),
        )
        .returning({ id: aiConversations.id });
      return updated.length !== 0;
    });
  }

  async read(owner: HistoryOwner) {
    return this.withOwner(owner, async (db) => {
      const searches = (await this.searchList(db, owner)).map(
        ({ term, searchedAt }) => ({
          term,
          searchedAt,
        }),
      );
      const conversations = await db
        .select({
          id: aiConversations.id,
          updatedAt: aiConversations.updatedAt,
        })
        .from(aiConversations)
        .where(this.conversationOwner(owner))
        .orderBy(desc(aiConversations.updatedAt))
        .limit(20);
      return { searches, conversations };
    });
  }

  async readConversation(owner: HistoryOwner, id: string) {
    return this.withOwner(owner, async (db) => {
      const [conversation] = await db
        .select({
          id: aiConversations.id,
          messages: aiConversations.messages,
          updatedAt: aiConversations.updatedAt,
        })
        .from(aiConversations)
        .where(and(eq(aiConversations.id, id), this.conversationOwner(owner)));
      return (
        conversation && {
          ...conversation,
          messages: conversation.messages.map((m) => this.unseal(id, m)),
        }
      );
    });
  }

  async transfer(db: DbOrTx, guestId: string, userId: string): Promise<void> {
    await this.lockPatientSearches(db, userId);
    await db.execute(sql`
      INSERT INTO ${recentSearches} (user_id, term, normalized_term, searched_at)
      SELECT ${userId}::uuid, term, normalized_term, searched_at FROM ${recentSearches}
      WHERE ${recentSearches.guestId} = ${guestId}
      ON CONFLICT (user_id, normalized_term) DO NOTHING
    `);
    await this.pruneSearches(db, { userId });
    await db.delete(recentSearches).where(eq(recentSearches.guestId, guestId));
    await db
      .update(aiConversations)
      .set({ guestId: null, userId })
      .where(eq(aiConversations.guestId, guestId));
  }

  private searchList(db: DbOrTx, owner: HistoryOwner) {
    return db
      .select({
        id: recentSearches.id,
        term: recentSearches.term,
        searchedAt: recentSearches.searchedAt,
      })
      .from(recentSearches)
      .where(this.searchOwner(owner))
      .orderBy(desc(recentSearches.searchedAt), desc(recentSearches.id))
      .limit(SEARCH_HISTORY_LIMIT);
  }

  private pruneSearches(db: DbOrTx, owner: HistoryOwner) {
    const overflow = db
      .select({ id: recentSearches.id })
      .from(recentSearches)
      .where(this.searchOwner(owner))
      .orderBy(desc(recentSearches.searchedAt), desc(recentSearches.id))
      .offset(SEARCH_HISTORY_LIMIT);
    return db
      .delete(recentSearches)
      .where(inArray(recentSearches.id, overflow));
  }

  private searchOwner(owner: HistoryOwner) {
    return 'guestId' in owner
      ? eq(recentSearches.guestId, owner.guestId)
      : eq(recentSearches.userId, owner.userId);
  }

  private lockPatientSearches(db: DbOrTx, userId: string) {
    // Serialize a patient's history edits with pending AUTH-5 transfers.
    return db.execute(
      sql`select pg_advisory_xact_lock(hashtextextended(${'search-history:' + userId}, 0))`,
    );
  }

  private withSearchWrite<T>(
    owner: HistoryOwner,
    run: (db: DbOrTx) => Promise<T>,
  ) {
    if ('guestId' in owner) return this.withOwner(owner, run);
    return this.db.transaction(async (tx) => {
      await this.lockPatientSearches(tx, owner.userId);
      return run(tx);
    });
  }

  private conversationOwner(owner: HistoryOwner) {
    return 'guestId' in owner
      ? eq(aiConversations.guestId, owner.guestId)
      : eq(aiConversations.userId, owner.userId);
  }

  private withOwner<T>(owner: HistoryOwner, run: (db: DbOrTx) => Promise<T>) {
    if ('userId' in owner) return run(this.db);
    return this.db.transaction(async (tx) => {
      await this.guests.lockActive(tx, owner.guestId);
      return run(tx);
    });
  }
}
