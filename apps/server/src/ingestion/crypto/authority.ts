import type { Transaction } from 'kysely';
import type { DatabaseSchema } from '../../database.js';
import { delegation } from '../../access/delegation.js';
import { sessionAuthenticated } from '../../access/personal-access-tokens.js';

export interface CryptoDataOwner {
  readonly actorId: string;
  readonly financialSpaceId: string;
  readonly sessionId?: string | undefined;
}

/** Only the already-authorized, request-bound OAuth transaction can replace a session. */
export async function cryptoDataAuthenticated(
  trx: Transaction<DatabaseSchema>,
  owner: CryptoDataOwner,
  write: boolean,
): Promise<boolean> {
  const granted = delegation();
  if (granted)
    return (
      granted.trx === trx &&
      granted.principal.actorId === owner.actorId &&
      granted.principal.financialSpaceId === owner.financialSpaceId &&
      !granted.principal.pat &&
      (!write || granted.principal.canWrite)
    );
  return owner.sessionId !== undefined && sessionAuthenticated(trx, owner.sessionId, owner.actorId);
}
