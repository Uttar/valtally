// tenancy-family: imports
import { createHmac } from 'node:crypto';
import type { Transaction } from 'kysely';
import type { DatabaseSchema } from '../database.js';
import { canonicalImportValue, createImportIdentity } from './identity.js';
import { createBankSecretVault, type SecretIdentity } from './banking/secrets.js';
import type { BankOwner } from './banking/credentials.js';

export interface BankIdentityNamespace {
  readonly provider: string;
  readonly applicationId: string;
  readonly identificationHash: string;
}
const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const keyDigest = (keyHex: string, value: string) => {
  const key = Buffer.from(keyHex, 'hex');
  try {
    return createHmac('sha256', key).update(value).digest('hex');
  } finally {
    key.fill(0);
  }
};
function csvBinding(space: string, adapter: string): SecretIdentity {
  return {
    financialSpaceId: space,
    actorId: space,
    id: space,
    provider: `import-identity.csv/v1/${adapter}`,
  };
}
function bankBinding(owner: BankOwner, namespace: BankIdentityNamespace): SecretIdentity {
  return {
    ...owner,
    id: owner.actorId,
    provider: `import-identity.banking/v1/${JSON.stringify([
      namespace.provider,
      namespace.applicationId,
      namespace.identificationHash,
    ])}`,
  };
}
function readKey(master: Buffer, binding: SecretIdentity, envelope: string) {
  try {
    const value = JSON.parse(createBankSecretVault(master).open(binding, envelope)) as {
      key: string;
      source_actor?: string;
    };
    if (!/^[a-f0-9]{64}$/.test(value.key)) throw new Error();
    return value;
  } catch {
    throw new Error('legacy_identity_unavailable');
  }
}
/** Operator helper: accepts a derived identity key, never a persisted source master key. */
export function sealCsvImportIdentityKey(
  master: Buffer,
  space: string,
  adapter: string,
  key: Buffer,
) {
  if (key.length !== 32) throw new Error('legacy_identity_unavailable');
  return createBankSecretVault(master).seal(
    csvBinding(space, adapter),
    JSON.stringify({ key: key.toString('hex') }),
  );
}
export function sealBankImportIdentityKey(
  master: Buffer,
  owner: BankOwner,
  namespace: BankIdentityNamespace,
  key: Buffer,
  sourceActor = owner.actorId,
) {
  if (key.length !== 32 || !UUID.test(sourceActor)) throw new Error('legacy_identity_unavailable');
  return createBankSecretVault(master).seal(
    bankBinding(owner, namespace),
    JSON.stringify({ key: key.toString('hex'), source_actor: sourceActor }),
  );
}
/** CSV identities are shared by the whole space/adapter; RLS still checks membership. */
export async function resolveCsvImportIdentity(
  trx: Transaction<DatabaseSchema>,
  master: Buffer,
  space: string,
  adapter = 'easyfinance-csv.v1',
) {
  const row = await trx
    .selectFrom('csv_import_identity_keys')
    .select('envelope')
    .where('financial_space_id', '=', space)
    .where('adapter_version', '=', adapter)
    .executeTakeFirst();
  if (!row) return createImportIdentity(master, space, adapter);
  const legacy = readKey(master, csvBinding(space, adapter), row.envelope);
  return (purpose: string, value: unknown) =>
    keyDigest(legacy.key, JSON.stringify([purpose, canonicalImportValue(value)]));
}
/** Only durable bank history fingerprints use the old actor/key; authorization remains native. */
export async function resolveBankHistoryIdentity(
  trx: Transaction<DatabaseSchema>,
  master: Buffer,
  owner: BankOwner,
  namespace: BankIdentityNamespace,
) {
  const row = await trx
    .selectFrom('bank_import_identity_keys')
    .select('envelope')
    .where('financial_space_id', '=', owner.financialSpaceId)
    .where('owner_user_id', '=', owner.actorId)
    .where('provider', '=', namespace.provider)
    .where('application_id', '=', namespace.applicationId)
    .where('identification_hash', '=', namespace.identificationHash)
    .executeTakeFirst();
  if (!row) {
    const unconfirmed = await trx
      .selectFrom('bank_import_identity_keys')
      .select('provider')
      .where('financial_space_id', '=', owner.financialSpaceId)
      .where('owner_user_id', '=', owner.actorId)
      .where('provider', '=', namespace.provider)
      .limit(1)
      .executeTakeFirst();
    if (unconfirmed) throw new Error('legacy_namespace_unconfirmed');
    const vault = createBankSecretVault(master);
    return (value: unknown) =>
      vault.digest(
        JSON.stringify(['bank-history/v1', owner.financialSpaceId, owner.actorId, value]),
      );
  }
  const legacy = readKey(master, bankBinding(owner, namespace), row.envelope);
  if (!legacy.source_actor || !UUID.test(legacy.source_actor))
    throw new Error('legacy_identity_unavailable');
  return (value: unknown) =>
    keyDigest(
      legacy.key,
      JSON.stringify(['bank-history/v1', owner.financialSpaceId, legacy.source_actor, value]),
    );
}
