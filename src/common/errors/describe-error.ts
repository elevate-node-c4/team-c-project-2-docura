/**
 * An error as one line for the log. Drizzle wraps database errors as "Failed query:
 * <sql> params: <values>", and the values can be emails, password hashes or a patient's
 * appointment. Log the database's own error instead.
 */
export function describeError(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  const cause = error.cause;
  if (error.message.startsWith('Failed query:') && cause instanceof Error) {
    const code = (cause as { code?: unknown }).code;
    return `${cause.name}: ${cause.message}${typeof code === 'string' ? ` (code ${code})` : ''}`;
  }
  return `${error.name}: ${error.message}`;
}
