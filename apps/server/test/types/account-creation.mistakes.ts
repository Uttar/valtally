// Compile-only regression examples: never imported or executed by runtime/tests.
import { name } from '@gdp-ts/core';
import type { Transaction } from 'kysely';
import type { DatabaseSchema } from '../../src/database.js';
import { UserId, SpaceId, AccountId } from '../../src/lib/ids.js';
import { userIsSpaceMember } from '../../src/access/proofs/user-is-space-member.js';
import {
  createAccountWithMembership,
  type AccountCreationOwners,
  type AccountCreationFields,
} from '../../src/ledger/account-creation.js';
import type { SpacesService } from '../../src/access/spaces.js';
import type { AccountAuthentication } from '../../src/ledger/accounts.js';

export function accountCreationMistakes(
  trx: Transaction<DatabaseSchema>,
  owners: AccountCreationOwners,
  spaces: Pick<SpacesService, 'isMember'>,
  fields: AccountCreationFields,
  authentication: AccountAuthentication,
) {
  const user = UserId('10000000-0000-4000-8000-000000000001');
  const space = SpaceId('20000000-0000-4000-8000-000000000001');
  // @ts-expect-error A financial space is not a user, even though both are strings.
  const wrongUser: UserId = space;
  // @ts-expect-error An account is not a financial space.
  const wrongSpace: SpaceId = AccountId('30000000-0000-4000-8000-000000000001');
  void wrongUser;
  void wrongSpace;
  // @ts-expect-error A named identity cannot escape its callback scope.
  name(user, (actor) => actor);

  return name(user, space, trx, async (actor, financialSpace, transaction) => {
    const membership = await userIsSpaceMember(spaces, actor, financialSpace, transaction);
    if (!membership) return;
    await createAccountWithMembership(
      owners,
      actor,
      financialSpace,
      transaction,
      fields,
      authentication,
      membership,
    );
    await createAccountWithMembership(
      owners,
      // @ts-expect-error A raw user ID cannot replace its checked named actor.
      user,
      financialSpace,
      transaction,
      fields,
      authentication,
      membership,
    );
    await createAccountWithMembership(
      owners,
      actor,
      financialSpace,
      transaction,
      fields,
      authentication,
      // @ts-expect-error A failed check cannot authorize account creation.
      null,
    );
    // @ts-expect-error A sensitive creation cannot omit its membership proof.
    await createAccountWithMembership(
      owners,
      actor,
      financialSpace,
      transaction,
      fields,
      authentication,
    );
    await createAccountWithMembership(
      owners,
      actor,
      financialSpace,
      // @ts-expect-error A raw transaction cannot replace its checked named transaction.
      trx,
      fields,
      authentication,
      membership,
    );
    await createAccountWithMembership(
      owners,
      actor,
      // @ts-expect-error A raw space ID cannot replace its checked named space.
      space,
      transaction,
      fields,
      authentication,
      membership,
    );
    // @ts-expect-error Caller fields cannot select a second actor identity.
    const extraActor: AccountCreationFields = { ...fields, actorId: user };
    void extraActor;
    await name(UserId('10000000-0000-4000-8000-000000000002'), async (otherActor) => {
      await createAccountWithMembership(
        owners,
        otherActor,
        financialSpace,
        transaction,
        fields,
        authentication,
        // @ts-expect-error A proof about another actor cannot authorize this creation.
        membership,
      );
    });
    await name(SpaceId('20000000-0000-4000-8000-000000000002'), async (otherSpace) => {
      await createAccountWithMembership(
        owners,
        actor,
        otherSpace,
        transaction,
        fields,
        authentication,
        // @ts-expect-error A proof about another financial space cannot authorize this creation.
        membership,
      );
    });
    await name(trx, async (otherTransaction) => {
      await createAccountWithMembership(
        owners,
        actor,
        financialSpace,
        otherTransaction,
        fields,
        authentication,
        // @ts-expect-error Separately named transactions cannot share a membership proof.
        membership,
      );
    });
  });
}
