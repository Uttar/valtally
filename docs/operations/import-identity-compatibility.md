# Import identity compatibility

Schema 46 optionally retains derived identity keys for a one-off database move.
The operator preserves the financial-space UUID and all financial history IDs.
Without compatibility, a different application master key changes CSV file/resource
and bank history fingerprints, defeating existing duplicate checks.

Runtime only reads the two ingestion-owned tables. Seeding uses the migration role
and the existing space context; no public API or transfer service is provided.
Both tables use FORCE RLS and disappear with the financial-space erasure cascade.
Never store the source master key or use these keys for credentials, receipts or login.

- `csv_import_identity_keys`: primary key `(financial_space_id, adapter_version)`.
  Derive 32 bytes with HMAC-SHA256(source master,
  `valtally/<adapter_version>/<financial_space_id>`). Seal JSON `{key: <hex>}` using
  `sealCsvImportIdentityKey(prodMaster, spaceId, adapterVersion, derivedKey)`.
  CSV identities remain shared by authorized members, including later editors.
- `bank_import_identity_keys`: primary key `(financial_space_id, owner_user_id,
  provider, application_id, identification_hash)`. Derive 32 bytes with
  HKDF-SHA256(source master, empty salt, `valtally/banking/request/v1`, 32).
  Seal using `sealBankImportIdentityKey(prodMaster, owner, namespace, derivedKey,
  sourceActorId)`. `owner` contains `financialSpaceId` and `actorId`; `namespace`
  contains `provider`, `applicationId`, `identificationHash`. Original actor and
  space IDs normally remain unchanged. Only the typed actor prefix in bank history
  fingerprint input may use `sourceActorId`; authorization stays native.

Helpers live in `apps/server/src/ingestion/legacy-identity.ts`. They seal with the
existing banking vault under the destination master key. CSV AAD uses the space UUID
as actor and row ID, with provider `import-identity.csv/v1/<adapter_version>`.
Bank AAD uses the owner UUID as actor and row ID, with provider
`import-identity.banking/v1/` followed by JSON `[provider, application_id, identification_hash]`.
All UUIDs are lowercase. Plaintext bank JSON is `{key: <hex>, source_actor: <uuid>}`.

Bank reconnects retain fingerprints only when the stable provider/application/account
namespace matches. Another namespace under a migrated provider is refused with
`legacy_namespace_unconfirmed` until continuity or a distinct account is established
by an explicit operator decision. Connection UUIDs do not select compatibility.
Missing lineage uses native identity behavior; an unreadable envelope fails closed.
Crypto identities, credentials and execution are outside this compatibility patch.
