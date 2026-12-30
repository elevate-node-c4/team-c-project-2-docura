import { AuthErrors } from './auth.errors';
import type { AuthRequest } from './auth.guards';

/** The id of the signed-in patient. The guard already checked it; this is for TypeScript. */
export function patientId(request: AuthRequest): string {
  if (!request.user) throw AuthErrors.unauthenticated();
  if (!request.user.emailVerified) throw AuthErrors.emailNotVerified();
  return request.user.userId;
}
