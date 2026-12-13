import { Injectable } from '@nestjs/common';
import { eq, isNull, sql } from 'drizzle-orm';
import {
  type Database,
  type DbOrTx,
  InjectDb,
  type Transaction,
} from '../../../database/database.module';
import { type Gender, type User, users } from '../../../database/schema';

export interface UnverifiedUserDetails {
  name: string;
  email: string;
  phone: string;
  gender: Gender;
  passwordHash: string;
}

export interface SavedUser {
  id: string;
  name: string;
  email: string;
  isNew: boolean;
}

export interface SignInUser {
  id: string;
  name: string;
  email: string;
  passwordHash: string;
  emailVerifiedAt: Date | null;
}

@Injectable()
export class UsersRepository {
  constructor(@InjectDb() private readonly db: Database) {}

  async findByEmail(
    email: string,
  ): Promise<{ id: string; emailVerifiedAt: Date | null } | undefined> {
    const [user] = await this.db
      .select({
        id: users.id,
        emailVerifiedAt: users.emailVerifiedAt,
      })
      .from(users)
      .where(eq(users.email, email))
      .limit(1);

    return user;
  }

  async findByEmailForSignIn(email: string): Promise<SignInUser | undefined> {
    const [user] = await this.db
      .select({
        id: users.id,
        name: users.name,
        email: users.email,
        passwordHash: users.passwordHash,
        emailVerifiedAt: users.emailVerifiedAt,
      })
      .from(users)
      .where(eq(users.email, email))
      .limit(1);

    return user;
  }

  async findAuthByIdForUpdate(
    tx: Transaction,
    userId: string,
  ): Promise<
    | { id: string; name: string; email: string; passwordHash: string }
    | undefined
  > {
    const [user] = await tx
      .select({
        id: users.id,
        name: users.name,
        email: users.email,
        passwordHash: users.passwordHash,
      })
      .from(users)
      .where(eq(users.id, userId))
      .for('update');
    return user;
  }

  async saveUnverified(
    tx: DbOrTx,
    details: UnverifiedUserDetails,
  ): Promise<SavedUser | undefined> {
    const { name, phone, gender, passwordHash } = details;

    const [user] = await tx
      .insert(users)
      .values(details)
      .onConflictDoUpdate({
        target: users.email,
        set: { name, phone, gender, passwordHash },
        setWhere: isNull(users.emailVerifiedAt),
      })
      .returning({
        id: users.id,
        name: users.name,
        email: users.email,
        isNew: sql<boolean>`(xmax = 0)`,
      });

    return user;
  }

  async findByEmailForUpdate(
    tx: Transaction,
    email: string,
  ): Promise<
    | {
        id: string;
        name: string;
        email: string;
        emailVerifiedAt: Date | null;
      }
    | undefined
  > {
    const [user] = await tx
      .select({
        id: users.id,
        name: users.name,
        email: users.email,
        emailVerifiedAt: users.emailVerifiedAt,
      })
      .from(users)
      .where(eq(users.email, email))
      .for('update');

    return user;
  }

  async markEmailVerified(tx: DbOrTx, userId: string): Promise<User> {
    const [user] = await tx
      .update(users)
      .set({ emailVerifiedAt: sql`now()` })
      .where(eq(users.id, userId))
      .returning();

    return user;
  }

  async updatePasswordHash(
    tx: DbOrTx,
    userId: string,
    passwordHash: string,
  ): Promise<void> {
    await tx.update(users).set({ passwordHash }).where(eq(users.id, userId));
  }
}
