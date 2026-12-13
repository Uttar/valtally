import { defineProof, type Named, type Proof } from '@gdp-ts/core';
import type { Transaction } from 'kysely';
import type { DatabaseSchema } from '../../database.js';
import type { UserId, SpaceId } from '../../lib/ids.js';
import type { SpacesService } from '../spaces.js';

const UserIsSpaceMember = defineProof('UserIsSpaceMember');
export interface UserIsSpaceMember<U, S, T> extends Proof<'UserIsSpaceMember', [U, S, T]> {}
// Named is structurally copyable in TypeScript. Bind a fresh proof to the actual
// frozen wrappers as well, so spread-and-override copies cannot change its subjects.
interface MembershipSubjects {
  readonly actor: object;
  readonly space: object;
  readonly transaction: object;
  readonly actorId: UserId;
  readonly financialSpaceId: SpaceId;
  readonly trx: Transaction<DatabaseSchema>;
}
const subjects = new WeakMap<object, MembershipSubjects>();

export function requireSpaceMembership<U, S, T>(
  membership: UserIsSpaceMember<U, S, T>,
  actor: Named<U, UserId>,
  space: Named<S, SpaceId>,
  transaction: Named<T, Transaction<DatabaseSchema>>,
): Pick<MembershipSubjects, 'actorId' | 'financialSpaceId' | 'trx'> {
  const checked = subjects.get(membership);
  if (
    checked?.actor !== actor ||
    checked.space !== space ||
    checked.transaction !== transaction ||
    checked.actorId !== actor.value ||
    checked.financialSpaceId !== space.value ||
    checked.trx !== transaction.value
  ) {
    throw new Error('Account creation requires membership for the checked named subjects');
  }
  return checked;
}

/** Membership at check time, bound to the exact actor, space and transaction names. */
export async function userIsSpaceMember<U, S, T>(
  spaces: Pick<SpacesService, 'isMember'>,
  actor: Named<U, UserId>,
  space: Named<S, SpaceId>,
  transaction: Named<T, Transaction<DatabaseSchema>>,
): Promise<UserIsSpaceMember<U, S, T> | null> {
  const actorId = actor.value;
  const financialSpaceId = space.value;
  const trx = transaction.value;
  const member = await spaces.isMember(trx, actorId, financialSpaceId);
  if (!member) return null;
  const membership = Object.freeze({ ...UserIsSpaceMember.prove(actor, space, transaction) });
  subjects.set(
    membership,
    Object.freeze({ actor, space, transaction, actorId, financialSpaceId, trx }),
  );
  return membership;
}
