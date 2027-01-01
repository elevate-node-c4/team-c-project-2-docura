import { type SQL, sql } from 'drizzle-orm';
import { doctorQuestions } from '../../../database/schema';

/** 20 hours: ask the team to hurry. 24 hours: our promise. 12 months: delete (BR-44). */
type Age = '20 hours' | '24 hours' | '12 months';

/** Uses the clock of the database, like the appointments do. */
export const olderThan = (age: Age): SQL =>
  sql`${doctorQuestions.createdAt} <= now() - ${age}::interval`;
