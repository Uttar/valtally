import { ImportPrecisionSchema, ImportCategorySchema } from '../ingestion/candidate.js';
import { CATEGORY_ICONS } from '../ledger/category-appearance.js';
import {
  CORRECTION_RECEIPT_PATTERN,
  CORRECTION_RECEIPT_MAX_LENGTH,
} from '../commands/correction-receipt.js';
import { Type, type Static } from '@sinclair/typebox';

import { MAXIMUM_PASSWORD_LENGTH } from '../access/credentials.js';
import {
  PAT_CREDENTIAL_LENGTH,
  PAT_CREDENTIAL_PATTERN,
  PAT_PUBLIC_PREFIX_LENGTH,
  PAT_PUBLIC_PREFIX_PATTERN,
  PAT_SCOPES,
} from '../access/personal-access-token.js';
import {
  OPENING_RECEIPT_MAX_LENGTH,
  OPENING_RECEIPT_PATTERN,
} from '../commands/opening-receipt.js';
import {
  TRANSACTION_RECEIPT_MAX_LENGTH,
  TRANSACTION_RECEIPT_PATTERN,
} from '../commands/transaction-receipt.js';
import {
  TRANSFER_RECEIPT_MAX_LENGTH,
  TRANSFER_RECEIPT_PATTERN,
} from '../commands/transfer-receipt.js';
import { OPENING_QUANTITY_MAX_LENGTH, OPENING_QUANTITY_PATTERN } from '../ledger/opening-amount.js';
import { LIMITS } from '../limits.js';
import { UI_LOCALES } from '../locales.js';

/**
 * The runtime schemas of the public contract. They validate every request, serialize
 * every response, and are the single source the committed OpenAPI document is emitted
 * from, so the contract cannot describe a server that does not exist.
 *
 * Every request object is closed: a property the contract does not declare is a
 * rejected request rather than a silently ignored one.
 */

/** Bounds are shape limits, so a violation is a malformed request, not a domain rule. */
const USERNAME_MAX_LENGTH = 64;
const SETUP_SECRET_MAX_LENGTH = 256;
const IDENTIFIER_PATTERN = '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
const PAGE_SIZE_PATTERN = '^([1-9]|[1-9][0-9]|1[0-9]{2}|200)$';

export const FieldIssueSchema = Type.Object(
  {
    pointer: Type.String({ description: 'JSON Pointer to the property that was rejected.' }),
    code: Type.Union(
      [Type.Literal('required'), Type.Literal('invalid'), Type.Literal('unexpected')],
      {
        description: 'Stable machine-readable reason the property was rejected.',
      },
    ),
  },
  { $id: 'FieldIssue', additionalProperties: false },
);

export const ProblemSchema = Type.Object(
  {
    type: Type.String(),
    title: Type.String(),
    status: Type.Integer(),
    code: Type.String({ description: 'Stable machine-readable error code.' }),
    correlation_id: Type.String({ description: 'Identifier shared with the server log.' }),
    errors: Type.Optional(Type.Array(Type.Ref(FieldIssueSchema))),
    import_category: Type.Optional(ImportCategorySchema),
    import_precision: Type.Optional(ImportPrecisionSchema),
    quota: Type.Optional(
      Type.Object(
        {
          financial_space_id: Type.String({ format: 'uuid' }),
          usage: Type.String({ pattern: '^[0-9]+$' }),
          operation_limit: Type.String({ pattern: '^[0-9]+$' }),
          state: Type.Union(['unlimited', 'trial', 'free', 'pro'].map((v) => Type.Literal(v))),
          trial_ends_at: Type.String({ format: 'date-time' }),
        },
        { additionalProperties: false },
      ),
    ),
  },
  {
    $id: 'Problem',
    additionalProperties: false,
    description: 'RFC 9457 Problem Details. Carries no diagnostic prose.',
  },
);

export const UserSchema = Type.Object(
  {
    id: Type.String({ format: 'uuid' }),
    username: Type.String(),
  },
  { $id: 'User', additionalProperties: false },
);

export const SessionStateSchema = Type.Object(
  {
    authenticated: Type.Boolean(),
    demo_available: Type.Optional(Type.Boolean({ description: 'Public demo sign-in is enabled.' })),
    read_only: Type.Optional(
      Type.Boolean({ description: 'This demo session allows browsing one synthetic space.' }),
    ),
    setup_required: Type.Boolean({
      description: 'True until the instance owner exists; the bootstrap route then closes.',
    }),
    csrf_token: Type.String({
      description: 'Token to return in the X-Valtally-Csrf header on state-changing requests.',
    }),
    user: Type.Optional(Type.Ref(UserSchema)),
    identity_provider: Type.Optional(
      Type.Object(
        {
          managed_account: Type.Boolean({
            description: 'This session belongs to the configured identity provider.',
          }),
          recent_authentication: Type.Boolean({
            description: 'Provider authentication is recent enough for sensitive account actions.',
          }),
          account_url: Type.String({
            format: 'uri',
            description: 'Configured identity account and security console.',
          }),
          account_links: Type.Optional(
            Type.Object(
              {
                profile: Type.String({ format: 'uri' }),
                security: Type.String({ format: 'uri' }),
                sessions: Type.String({ format: 'uri' }),
                connections: Type.String({ format: 'uri' }),
              },
              {
                additionalProperties: false,
                description:
                  'Provider-owned profile, credentials, sessions and linked-account pages.',
              },
            ),
          ),
          logout_url: Type.String({
            format: 'uri',
            description: 'End the identity-provider browser session after local logout.',
          }),
        },
        { additionalProperties: false },
      ),
    ),
  },
  { additionalProperties: false },
);

export const EstablishedSessionSchema = Type.Object(
  {
    user: Type.Ref(UserSchema),
    csrf_token: Type.String(),
  },
  { additionalProperties: false },
);

export const BootstrapRequestSchema = Type.Object(
  {
    username: Type.String({ maxLength: USERNAME_MAX_LENGTH }),
    password: Type.String({ maxLength: MAXIMUM_PASSWORD_LENGTH }),
    setup_secret: Type.Optional(
      Type.String({
        maxLength: SETUP_SECRET_MAX_LENGTH,
        description: 'The one-time setup secret. Required unless the client is on loopback.',
      }),
    ),
  },
  { additionalProperties: false },
);

export const LoginRequestSchema = Type.Object(
  {
    username: Type.String({ maxLength: USERNAME_MAX_LENGTH }),
    password: Type.String({ maxLength: MAXIMUM_PASSWORD_LENGTH }),
  },
  { additionalProperties: false },
);

export const ReauthenticateRequestSchema = Type.Object(
  { password: Type.String({ maxLength: MAXIMUM_PASSWORD_LENGTH }) },
  { additionalProperties: false },
);

const PatScopeSchema = Type.Union(
  PAT_SCOPES.map((scope) => Type.Literal(scope)),
  {
    description: 'One bounded EasyFinance MVP authority granted to a personal access token.',
  },
);

export const PersonalAccessTokenSchema = Type.Object(
  {
    id: Type.String({ format: 'uuid' }),
    financial_space_id: Type.String({ format: 'uuid' }),
    prefix: Type.String({
      pattern: PAT_PUBLIC_PREFIX_PATTERN,
      minLength: PAT_PUBLIC_PREFIX_LENGTH,
      maxLength: PAT_PUBLIC_PREFIX_LENGTH,
    }),
    scopes: Type.Array(PatScopeSchema, { minItems: 1, maxItems: PAT_SCOPES.length }),
    expires_at: Type.Union([Type.String({ format: 'date-time' }), Type.Null()]),
    last_used_at: Type.Union([Type.String({ format: 'date-time' }), Type.Null()]),
    revoked_at: Type.Union([Type.String({ format: 'date-time' }), Type.Null()]),
    created_at: Type.String({ format: 'date-time' }),
  },
  { $id: 'PersonalAccessToken', additionalProperties: false },
);

export const PersonalAccessTokenListSchema = Type.Object(
  {
    personal_access_tokens: Type.Array(Type.Ref(PersonalAccessTokenSchema), {
      maxItems: LIMITS.list.maximumPageSize,
    }),
    next_cursor: Type.Union([Type.String({ pattern: IDENTIFIER_PATTERN }), Type.Null()]),
  },
  { additionalProperties: false },
);

export const PersonalAccessTokenPageQuerySchema = Type.Object(
  {
    cursor: Type.Optional(
      Type.String({
        pattern: IDENTIFIER_PATTERN,
        description: 'The `next_cursor` of the previous page.',
      }),
    ),
    limit: Type.Optional(
      Type.String({
        pattern: PAGE_SIZE_PATTERN,
        description: `How many tokens to return, from 1 to ${String(LIMITS.list.maximumPageSize)}.`,
      }),
    ),
  },
  { additionalProperties: false },
);

export const IssuePersonalAccessTokenRequestSchema = Type.Object(
  {
    scopes: Type.Optional(
      Type.Array(PatScopeSchema, {
        minItems: 1,
        maxItems: PAT_SCOPES.length,
        uniqueItems: true,
      }),
    ),
    expires_at: Type.Optional(Type.String({ format: 'date-time' })),
  },
  { additionalProperties: false },
);

export const IssuedPersonalAccessTokenSchema = Type.Object(
  {
    token: Type.String({
      description: 'Opaque credential disclosed only in this successful creation response.',
      pattern: PAT_CREDENTIAL_PATTERN,
      minLength: PAT_CREDENTIAL_LENGTH,
      maxLength: PAT_CREDENTIAL_LENGTH,
    }),
    personal_access_token: Type.Ref(PersonalAccessTokenSchema),
  },
  { additionalProperties: false },
);

/**
 * Stated inline at each use rather than shared by reference, because a request the
 * server reads has to keep its narrowed type all the way into the handler.
 */
export const LocaleSchema = Type.Union(
  // Indexed rather than mapped, so each member keeps its own literal type and a handler
  // receives `'en' | 'ru' | 'fr'` instead of a widened string. A unit test holds this list and
  // the one in `locales.ts` to the same length and the same members.
  [Type.Literal(UI_LOCALES[0]), Type.Literal(UI_LOCALES[1]), Type.Literal(UI_LOCALES[2])],
  { description: 'A locale this release ships a complete message catalog for.' },
);

const ASSET_CODE_PATTERN = '^[A-Z][A-Z0-9]{2,11}$';
const ASSET_NETWORK_PATTERN = '^[a-z0-9][a-z0-9._-]{0,63}$';
const ASSET_CONTRACT_PATTERN = '^[A-Za-z0-9:._-]{1,128}$';

export const AssetSchema = Type.Object(
  {
    display_name: Type.Optional(Type.Union([Type.String({ maxLength: 120 }), Type.Null()])),
    short_designation: Type.Optional(Type.Union([Type.String({ maxLength: 24 }), Type.Null()])),
    presentation_version: Type.Optional(Type.Integer({ minimum: 1 })),
    id: Type.String({ format: 'uuid' }),
    code: Type.String({ description: 'Canonical upper-case asset code, such as RUB.' }),
    kind: Type.Unsafe<'fiat' | 'crypto'>({ type: 'string', enum: ['fiat', 'crypto'] }),
    decimal_places: Type.Integer({
      description: 'Minor-unit digits the asset holds. Never a binary floating-point scale.',
    }),
    display_precision: Type.Integer({
      description: 'Digits shown. It only ever coarsens what the asset holds.',
    }),
  },
  { $id: 'Asset', additionalProperties: false },
);

/** The new account surface exposes the complete exact identity without changing Asset v1. */
export const AccountAssetSchema = Type.Object(
  {
    display_name: Type.Optional(Type.Union([Type.String({ maxLength: 120 }), Type.Null()])),
    short_designation: Type.Optional(Type.Union([Type.String({ maxLength: 24 }), Type.Null()])),
    presentation_version: Type.Optional(Type.Integer({ minimum: 1 })),
    id: Type.String({ format: 'uuid' }),
    code: Type.String({
      pattern: ASSET_CODE_PATTERN,
      description: 'Canonical upper-case asset code, such as RUB.',
    }),
    kind: Type.Unsafe<'fiat' | 'crypto'>({ type: 'string', enum: ['fiat', 'crypto'] }),
    decimal_places: Type.Integer({
      minimum: 0,
      maximum: 30,
      description: 'Minor-unit digits the asset holds. Never a binary floating-point scale.',
    }),
    display_precision: Type.Integer({
      minimum: 0,
      maximum: 30,
      description: 'Digits shown. It only ever coarsens what the asset holds.',
    }),
    network: Type.Union([Type.String({ pattern: ASSET_NETWORK_PATTERN }), Type.Null()], {
      description: 'Canonical crypto network identity, or null when it does not apply.',
    }),
    contract_address: Type.Union([Type.String({ pattern: ASSET_CONTRACT_PATTERN }), Type.Null()], {
      description: 'Crypto contract identity on the stated network, or null.',
    }),
  },
  { $id: 'AccountAsset', additionalProperties: false },
);

export const AccountGroupSchema = Type.Union([
  Type.Literal('money'),
  Type.Literal('receivables'),
  Type.Literal('liabilities'),
  Type.Literal('investments'),
  Type.Literal('property'),
]);

export const AccountSchema = Type.Object(
  {
    account_group: Type.Optional(AccountGroupSchema),
    icon_url: Type.Optional(
      Type.Union([
        Type.String({ pattern: '^/assets/service-icons/[a-f0-9]{64}\\.png$' }),
        Type.Null(),
      ]),
    ),
    service_id: Type.Optional(
      Type.Union([Type.String({ format: 'uuid' }), Type.Null()], {
        description:
          'Direct service placement. Accounts in a wallet inherit its service and have a null service_id.',
      }),
    ),
    wallet_id: Type.Optional(Type.Union([Type.String({ format: 'uuid' }), Type.Null()])),
    group_name: Type.Optional(Type.Union([Type.String({ maxLength: 80 }), Type.Null()])),
    comment: Type.Optional(Type.Union([Type.String({ maxLength: 2000 }), Type.Null()])),
    favorite: Type.Optional(Type.Boolean()),
    id: Type.String({ format: 'uuid' }),
    archived: Type.Optional(Type.Boolean()),
    name: Type.String({ maxLength: 80 }),
    account_type: Type.Union([Type.Literal('generic'), Type.Literal('cash'), Type.Literal('bank')]),
    accounting_role: Type.Union([Type.Literal('asset'), Type.Literal('liability')]),
    normal_balance: Type.Union([Type.Literal('debit'), Type.Literal('credit')]),
    posting_sign_convention: Type.Literal('debit_positive'),
    asset_policy: Type.Object(
      {
        kind: Type.Literal('single_asset'),
        asset: Type.Ref(AccountAssetSchema),
      },
      { additionalProperties: false },
    ),
    version: Type.Integer({ minimum: 1 }),
  },
  {
    $id: 'Account',
    additionalProperties: false,
    description:
      'An exact single-asset user account. Posting signs are debit-positive and the normal balance is derived from its role.',
  },
);

export const AccountListSchema = Type.Object(
  {
    accounts: Type.Array(Type.Ref(AccountSchema), { maxItems: LIMITS.list.maximumPageSize }),
    next_cursor: Type.Union([Type.String({ pattern: IDENTIFIER_PATTERN }), Type.Null()]),
  },
  { additionalProperties: false },
);

export const ExactQuantitySchema = Type.String({
  pattern: OPENING_QUANTITY_PATTERN,
  maxLength: OPENING_QUANTITY_MAX_LENGTH,
  description: 'Canonical signed base-10 quantity. It is never a binary floating-point value.',
});

const LedgerVersionSchema = Type.String({
  pattern: '^(?:0|[1-9][0-9]{0,18})$',
  minLength: 1,
  maxLength: 19,
  description: 'The exact monotonic per-space Ledger version as a decimal string.',
});

export const AccountOpeningCommandSchema = Type.Object(
  {
    expected_revision_id: Type.Optional(
      Type.String({
        format: 'uuid',
        description:
          'Replace the current opening only if its revision matches. Omit to create the first opening. Zero removes its financial effect while preserving history.',
      }),
    ),
    amount: Type.Object(
      {
        asset_id: Type.String({ pattern: IDENTIFIER_PATTERN }),
        quantity: ExactQuantitySchema,
      },
      { additionalProperties: false },
    ),
    effective_date: Type.String({
      format: 'date',
      pattern: '^\\d{4}-\\d{2}-\\d{2}$',
      minLength: 10,
      maxLength: 10,
    }),
  },
  { $id: 'AccountOpeningCommand', additionalProperties: false },
);

export const AccountBalanceSchema = Type.Object(
  {
    opening: Type.Optional(
      Type.Union([
        Type.Null(),
        Type.Object(
          {
            revision_id: Type.String({ format: 'uuid' }),
            quantity: ExactQuantitySchema,
            effective_date: Type.String({ format: 'date' }),
          },
          { additionalProperties: false },
        ),
      ]),
    ),
    account_id: Type.String({ format: 'uuid' }),
    asset: Type.Ref(AccountAssetSchema),
    accounting_role: Type.Union([Type.Literal('asset'), Type.Literal('liability')]),
    quantity: ExactQuantitySchema,
    natural_quantity: ExactQuantitySchema,
    presentation: Type.Union([Type.Literal('ledger'), Type.Literal('amount_owed')]),
    posting_sign_convention: Type.Literal('debit_positive'),
    ledger_version: LedgerVersionSchema,
  },
  { $id: 'AccountBalance', additionalProperties: false },
);

const OpeningConsequenceSchema = Type.Union([
  Type.Object(
    {
      leg: Type.Literal('account'),
      account_id: Type.String({ format: 'uuid' }),
      quantity: ExactQuantitySchema,
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      leg: Type.Literal('opening_equity'),
      quantity: ExactQuantitySchema,
    },
    { additionalProperties: false },
  ),
]);

export const AccountOpeningPreviewSchema = Type.Object(
  {
    command: Type.Ref(AccountOpeningCommandSchema),
    account: Type.Object(
      {
        id: Type.String({ format: 'uuid' }),
        accounting_role: Type.Union([Type.Literal('asset'), Type.Literal('liability')]),
      },
      { additionalProperties: false },
    ),
    ledger_quantity: ExactQuantitySchema,
    consequences: Type.Array(OpeningConsequenceSchema, { maxItems: 2 }),
    projected_balance: Type.Object(
      {
        quantity: ExactQuantitySchema,
        natural_quantity: ExactQuantitySchema,
      },
      { additionalProperties: false },
    ),
    commit_required: Type.Boolean(),
    receipt: Type.Union([
      Type.String({ pattern: OPENING_RECEIPT_PATTERN, maxLength: OPENING_RECEIPT_MAX_LENGTH }),
      Type.Null(),
    ]),
    receipt_expires_at: Type.Union([Type.String({ format: 'date-time' }), Type.Null()]),
  },
  { $id: 'AccountOpeningPreview', additionalProperties: false },
);

export const CommitAccountOpeningRequestSchema = Type.Object(
  {
    command: Type.Ref(AccountOpeningCommandSchema),
    receipt: Type.String({
      pattern: OPENING_RECEIPT_PATTERN,
      maxLength: OPENING_RECEIPT_MAX_LENGTH,
    }),
  },
  { additionalProperties: false },
);

export const CommitAccountOpeningResultSchema = Type.Object(
  {
    journal_entry_id: Type.String({ format: 'uuid' }),
    journal_entry_revision_id: Type.String({ format: 'uuid' }),
    ledger_version: LedgerVersionSchema,
  },
  { $id: 'CommitAccountOpeningResult', additionalProperties: false },
);

export const CategoryAppearanceProperties = {
  icon: Type.Optional(Type.Union([Type.String({ enum: [...CATEGORY_ICONS] }), Type.Null()])),
  color: Type.Optional(Type.Union([Type.String({ pattern: '^#[0-9a-fA-F]{6}$' }), Type.Null()])),
  sort_order: Type.Optional(Type.Integer({ minimum: -1000000, maximum: 1000000 })),
};

export const CategorySchema = Type.Object(
  {
    ...CategoryAppearanceProperties,
    path: Type.Optional(Type.String()),
    depth: Type.Optional(Type.Integer({ minimum: 1, maximum: 4 })),
    has_children: Type.Optional(Type.Boolean()),
    parent_id: Type.Optional(Type.Union([Type.String({ format: 'uuid' }), Type.Null()])),
    archived: Type.Optional(Type.Boolean()),
    id: Type.String({ format: 'uuid' }),
    name: Type.String({ maxLength: 80 }),
    direction: Type.Union([Type.Literal('expense'), Type.Literal('income')]),
    version: Type.Integer({ minimum: 1 }),
  },
  { $id: 'Category', additionalProperties: false },
);

export const CategoryListSchema = Type.Object(
  {
    categories: Type.Array(Type.Ref(CategorySchema), { maxItems: LIMITS.list.maximumPageSize }),
    next_cursor: Type.Union([Type.String({ pattern: IDENTIFIER_PATTERN }), Type.Null()]),
  },
  { additionalProperties: false },
);

export const CreateCategoryRequestSchema = Type.Object(
  {
    ...CategoryAppearanceProperties,
    parent_id: Type.Optional(Type.Union([Type.String({ format: 'uuid' }), Type.Null()])),
    name: Type.String({ maxLength: 80 }),
    direction: Type.Union([Type.Literal('expense'), Type.Literal('income')]),
  },
  { additionalProperties: false },
);

export const FieldSelectionsSchema = Type.Array(
  Type.Object(
    { field_id: Type.String({ format: 'uuid' }), option_id: Type.String({ format: 'uuid' }) },
    { additionalProperties: false },
  ),
  { maxItems: 64 },
);
export const FieldValuesSchema = Type.Array(
  Type.Object(
    {
      field_id: Type.String({ format: 'uuid' }),
      option_id: Type.String({ format: 'uuid' }),
      field_name: Type.String(),
      option_name: Type.String(),
    },
    { additionalProperties: false },
  ),
  { maxItems: 64 },
);
export const HouseholdFilters = {
  person_id: Type.Optional(Type.String({ format: 'uuid' })),
  field_id: Type.Optional(Type.String({ format: 'uuid' })),
  option_id: Type.Optional(Type.String({ format: 'uuid' })),
};
export const TransactionItemsSchema = Type.Array(
  Type.Object(
    {
      name: Type.String({ minLength: 1, maxLength: 240 }),
      amount: ExactQuantitySchema,
      category_id: Type.Optional(Type.String({ pattern: IDENTIFIER_PATTERN })),
      quantity: Type.Optional(
        Type.String({ maxLength: 40, pattern: '^(0|[1-9][0-9]*)(\\.[0-9]{0,5}[1-9])?$' }),
      ),
      unit: Type.Optional(Type.String({ minLength: 1, maxLength: 24 })),
      unit_price: Type.Optional(ExactQuantitySchema),
      discount: Type.Optional(ExactQuantitySchema),
    },
    { additionalProperties: false },
  ),
  {
    maxItems: 200,
    description:
      'Ordered optional line items, bounded to 64000 UTF-8 JSON bytes. Creation with nonempty items uses /itemized-transactions/preview and /itemized-transactions/commit. Amount is authoritative in the transaction asset. The undetailed remainder uses category_id on the operation. Omitted edit items preserve them; [] clears them. Optional quantity/price/discount do not silently recalculate amounts.',
  },
);
export const CategoryAllocationsSchema = Type.Array(
  Type.Object(
    {
      category_id: Type.String({ format: 'uuid' }),
      category_name: Type.String(),
      amount: ExactQuantitySchema,
    },
    { additionalProperties: false },
  ),
  { maxItems: 201 },
);
export const TransactionCommandSchema = Type.Object(
  {
    items: Type.Optional(TransactionItemsSchema),
    merchant: Type.Optional(
      Type.Union([Type.String({ maxLength: 2000 }), Type.Null()], {
        description:
          'Seller or counterparty from a bank statement. Omission on edit preserves it; null clears it.',
      }),
    ),
    comment: Type.Optional(Type.String({ maxLength: 2000 })),
    tags: Type.Optional(
      Type.Array(Type.String({ minLength: 1, maxLength: 80 }), {
        maxItems: 16,
        uniqueItems: true,
        description:
          'Exact new-name path; requires configuration:write in preview, commit and replay, even if a name already exists. At most 16 combined tags and tag_ids.',
      }),
    ),
    participant_id: Type.Optional(
      Type.Union([Type.String({ pattern: IDENTIFIER_PATTERN }), Type.Null()]),
    ),
    custom_fields: Type.Optional(FieldSelectionsSchema),
    tag_ids: Type.Optional(
      Type.Array(Type.String({ pattern: IDENTIFIER_PATTERN }), {
        maxItems: 16,
        uniqueItems: true,
        description:
          'Reuse exact existing tag identities without creating configuration; preserves imported names of any supported length. Combined JSON-encoded tag names must fit 800000 bytes so the journal can return the complete operation.',
      }),
    ),
    direction: Type.Union([Type.Literal('expense'), Type.Literal('income')]),
    account_id: Type.String({ pattern: IDENTIFIER_PATTERN }),
    category_id: Type.String({ pattern: IDENTIFIER_PATTERN }),
    amount: Type.Object(
      {
        asset_id: Type.String({ pattern: IDENTIFIER_PATTERN }),
        quantity: ExactQuantitySchema,
      },
      { additionalProperties: false },
    ),
    effective_date: Type.String({
      format: 'date',
      pattern: '^\\d{4}-\\d{2}-\\d{2}$',
      minLength: 10,
      maxLength: 10,
    }),
  },
  { $id: 'TransactionCommand', additionalProperties: false },
);

export const TransactionAccountLegSchema = Type.Object(
  {
    leg: Type.Literal('account'),
    account_id: Type.String({ format: 'uuid' }),
    quantity: ExactQuantitySchema,
  },
  { $id: 'TransactionAccountLeg', additionalProperties: false },
);

export const TransactionCategoryLegSchema = Type.Object(
  {
    leg: Type.Literal('category'),
    category_id: Type.String({ format: 'uuid' }),
    quantity: ExactQuantitySchema,
  },
  { $id: 'TransactionCategoryLeg', additionalProperties: false },
);

export const TransactionPreviewSchema = Type.Object(
  {
    command: Type.Ref(TransactionCommandSchema),
    account: Type.Object(
      {
        id: Type.String({ format: 'uuid' }),
        accounting_role: Type.Union([Type.Literal('asset'), Type.Literal('liability')]),
      },
      { additionalProperties: false },
    ),
    category: Type.Ref(CategorySchema),
    consequences: Type.Tuple([
      Type.Ref(TransactionAccountLegSchema),
      Type.Ref(TransactionCategoryLegSchema),
    ]),
    projected_balance: Type.Object(
      {
        quantity: ExactQuantitySchema,
        natural_quantity: ExactQuantitySchema,
      },
      { additionalProperties: false },
    ),
    receipt: Type.String({
      pattern: TRANSACTION_RECEIPT_PATTERN,
      maxLength: TRANSACTION_RECEIPT_MAX_LENGTH,
    }),
    receipt_expires_at: Type.String({ format: 'date-time' }),
  },
  { $id: 'TransactionPreview', additionalProperties: false },
);

export const ItemizedTransactionPreviewSchema = Type.Object(
  {
    ...TransactionPreviewSchema.properties,
    consequences: Type.Array(
      Type.Union([Type.Ref(TransactionAccountLegSchema), Type.Ref(TransactionCategoryLegSchema)]),
      { minItems: 2, maxItems: 202 },
    ),
  },
  { $id: 'ItemizedTransactionPreview', additionalProperties: false },
);
export const CommitTransactionRequestSchema = Type.Object(
  {
    command: Type.Ref(TransactionCommandSchema),
    receipt: Type.String({
      pattern: TRANSACTION_RECEIPT_PATTERN,
      maxLength: TRANSACTION_RECEIPT_MAX_LENGTH,
    }),
  },
  { additionalProperties: false },
);

export const CommitTransactionResultSchema = Type.Object(
  {
    journal_entry_id: Type.String({ format: 'uuid' }),
    journal_entry_revision_id: Type.String({ format: 'uuid' }),
    ledger_version: LedgerVersionSchema,
  },
  { $id: 'CommitTransactionResult', additionalProperties: false },
);

export const CurrentTransactionSchema = Type.Object(
  {
    items: Type.Optional(TransactionItemsSchema),
    merchant: Type.Optional(Type.Union([Type.String({ maxLength: 2000 }), Type.Null()])),
    comment: Type.Optional(Type.Union([Type.Null(), Type.String({ maxLength: 49152 })])),
    id: Type.String({ format: 'uuid' }),
    revision_id: Type.String({ format: 'uuid' }),
    kind: Type.Union([Type.Literal('expense'), Type.Literal('income')]),
    effective_date: Type.String({ format: 'date' }),
    account_id: Type.String({ format: 'uuid' }),
    category: Type.Ref(CategorySchema),
    asset: Type.Ref(AccountAssetSchema),
    quantity: ExactQuantitySchema,
    ledger_version: LedgerVersionSchema,
  },
  { $id: 'CurrentTransaction', additionalProperties: false },
);

export const TransactionListSchema = Type.Object(
  {
    transactions: Type.Array(Type.Ref(CurrentTransactionSchema), {
      maxItems: LIMITS.list.maximumPageSize,
    }),
    next_cursor: Type.Union([
      Type.String({ pattern: '^(0|[1-9][0-9]{0,18}):(0|[1-9][0-9]{0,18})$' }),
      Type.Null(),
    ]),
  },
  { additionalProperties: false },
);

export const TransactionPageQuerySchema = Type.Object(
  {
    cursor: Type.Optional(Type.String({ pattern: '^(0|[1-9][0-9]{0,18}):(0|[1-9][0-9]{0,18})$' })),
    limit: Type.Optional(Type.String({ pattern: PAGE_SIZE_PATTERN })),
    account_id: Type.Optional(Type.String({ format: 'uuid' })),
  },
  { additionalProperties: false },
);

const TransferAmountSchema = Type.Object(
  {
    asset_id: Type.String({ pattern: IDENTIFIER_PATTERN }),
    quantity: ExactQuantitySchema,
  },
  { additionalProperties: false },
);

export const TransferFeeSchema = Type.Object(
  {
    asset_id: Type.String({ pattern: IDENTIFIER_PATTERN }),
    quantity: ExactQuantitySchema,
    category_id: Type.String({ pattern: IDENTIFIER_PATTERN }),
    included_in_source: Type.Boolean(),
  },
  {
    additionalProperties: false,
    description:
      'Explicit positive source-currency expense on same-asset or FX transfers. Included fees reduce transferred principal; additional fees increase total debit. On same-asset transfers the destination quantity must equal that principal. Omitted on edit preserves, null removes.',
  },
);

export const TransferCommandSchema = Type.Object(
  {
    fee: Type.Optional(Type.Union([TransferFeeSchema, Type.Null()])),
    merchant: Type.Optional(
      Type.Union([Type.String({ maxLength: 2000 }), Type.Null()], {
        description:
          'Seller or counterparty from a bank statement. Omission on edit preserves it; null clears it.',
      }),
    ),
    comment: Type.Optional(Type.String({ maxLength: 2000 })),
    tags: Type.Optional(
      Type.Array(Type.String({ minLength: 1, maxLength: 80 }), {
        maxItems: 16,
        uniqueItems: true,
        description:
          'Exact new-name path; requires configuration:write in preview, commit and replay, even if a name already exists. At most 16 combined tags and tag_ids.',
      }),
    ),
    participant_id: Type.Optional(
      Type.Union([Type.String({ pattern: IDENTIFIER_PATTERN }), Type.Null()]),
    ),
    custom_fields: Type.Optional(FieldSelectionsSchema),
    tag_ids: Type.Optional(
      Type.Array(Type.String({ pattern: IDENTIFIER_PATTERN }), {
        maxItems: 16,
        uniqueItems: true,
        description:
          'Reuse exact existing tag identities without creating configuration; preserves imported names of any supported length. Combined JSON-encoded tag names must fit 800000 bytes so the journal can return the complete operation.',
      }),
    ),
    source_account_id: Type.String({ pattern: IDENTIFIER_PATTERN }),
    destination_account_id: Type.String({ pattern: IDENTIFIER_PATTERN }),
    source_amount: TransferAmountSchema,
    destination_amount: TransferAmountSchema,
    effective_date: Type.String({
      format: 'date',
      pattern: '^\\d{4}-\\d{2}-\\d{2}$',
      minLength: 10,
      maxLength: 10,
    }),
  },
  { $id: 'TransferCommand', additionalProperties: false },
);

const TransferConsequenceSchema = Type.Object(
  {
    leg: Type.Union([
      Type.Literal('source'),
      Type.Literal('source_trading'),
      Type.Literal('destination_trading'),
      Type.Literal('destination'),
    ]),
    account_id: Type.Optional(Type.String({ format: 'uuid' })),
    asset_id: Type.String({ format: 'uuid' }),
    quantity: ExactQuantitySchema,
  },
  { additionalProperties: false },
);

const ExecutionRateSchema = Type.Object(
  {
    numerator: Type.String({ pattern: '^[1-9][0-9]{0,107}$', maxLength: 108 }),
    denominator: Type.String({ pattern: '^[1-9][0-9]{0,107}$', maxLength: 108 }),
  },
  {
    additionalProperties: false,
    description:
      'Exact reduced destination-units-per-source-unit execution provenance for this revision; never a market observation.',
  },
);

export const TransferPreviewSchema = Type.Object(
  {
    command: Type.Ref(TransferCommandSchema),
    kind: Type.Union([Type.Literal('same_asset'), Type.Literal('fx')]),
    consequences: Type.Array(TransferConsequenceSchema, { minItems: 2, maxItems: 4 }),
    projected_balances: Type.Object(
      {
        source: Type.Object(
          { quantity: ExactQuantitySchema, natural_quantity: ExactQuantitySchema },
          { additionalProperties: false },
        ),
        destination: Type.Object(
          { quantity: ExactQuantitySchema, natural_quantity: ExactQuantitySchema },
          { additionalProperties: false },
        ),
      },
      { additionalProperties: false },
    ),
    execution_rate: Type.Union([ExecutionRateSchema, Type.Null()]),
    receipt: Type.String({
      pattern: TRANSFER_RECEIPT_PATTERN,
      maxLength: TRANSFER_RECEIPT_MAX_LENGTH,
    }),
    receipt_expires_at: Type.String({ format: 'date-time' }),
  },
  { $id: 'TransferPreview', additionalProperties: false },
);

export const FeeTransferPreviewSchema = Type.Object(
  {
    fee_category_name: Type.Union([Type.String(), Type.Null()]),
    ...TransferPreviewSchema.properties,
    source_exchange_quantity: ExactQuantitySchema,
    source_debit_quantity: ExactQuantitySchema,
    consequences: Type.Array(
      Type.Object(
        {
          ...TransferConsequenceSchema.properties,
          leg: Type.Union([
            ...TransferConsequenceSchema.properties.leg.anyOf,
            Type.Literal('fee_source'),
            Type.Literal('fee_category'),
          ]),
        },
        { additionalProperties: false },
      ),
      { minItems: 2, maxItems: 6 },
    ),
  },
  { $id: 'FeeTransferPreview', additionalProperties: false },
);

export const CommitTransferRequestSchema = Type.Object(
  {
    command: Type.Ref(TransferCommandSchema),
    receipt: Type.String({
      pattern: TRANSFER_RECEIPT_PATTERN,
      maxLength: TRANSFER_RECEIPT_MAX_LENGTH,
    }),
  },
  { additionalProperties: false },
);

export const CommitTransferResultSchema = Type.Object(
  {
    journal_entry_id: Type.String({ format: 'uuid' }),
    journal_entry_revision_id: Type.String({ format: 'uuid' }),
    ledger_version: LedgerVersionSchema,
  },
  { $id: 'CommitTransferResult', additionalProperties: false },
);

export const CurrentTransferSchema = Type.Object(
  {
    fee: Type.Optional(Type.Union([TransferFeeSchema, Type.Null()])),
    source_exchange_quantity: Type.Optional(ExactQuantitySchema),
    merchant: Type.Optional(Type.Union([Type.String({ maxLength: 2000 }), Type.Null()])),
    comment: Type.Optional(Type.Union([Type.Null(), Type.String({ maxLength: 49152 })])),
    id: Type.String({ format: 'uuid' }),
    revision_id: Type.String({ format: 'uuid' }),
    kind: Type.Union([Type.Literal('same_asset'), Type.Literal('fx')]),
    effective_date: Type.String({ format: 'date' }),
    source_account_id: Type.String({ format: 'uuid' }),
    destination_account_id: Type.String({ format: 'uuid' }),
    source_asset: Type.Ref(AccountAssetSchema),
    destination_asset: Type.Ref(AccountAssetSchema),
    source_quantity: {
      ...ExactQuantitySchema,
      description: 'Total source account debit, including any explicit commission.',
    },
    destination_quantity: ExactQuantitySchema,
    execution_rate: Type.Union([ExecutionRateSchema, Type.Null()]),
    ledger_version: LedgerVersionSchema,
  },
  { $id: 'CurrentTransfer', additionalProperties: false },
);

export const TransferListSchema = Type.Object(
  {
    transfers: Type.Array(Type.Ref(CurrentTransferSchema), {
      maxItems: LIMITS.list.maximumPageSize,
    }),
    next_cursor: Type.Union([
      Type.String({ pattern: '^(0|[1-9][0-9]{0,18}):(0|[1-9][0-9]{0,18})$' }),
      Type.Null(),
    ]),
  },
  { additionalProperties: false },
);

export const TransferPageQuerySchema = TransactionPageQuerySchema;

const OverviewPositionSchema = Type.Object(
  { asset: Type.Ref(AccountAssetSchema), quantity: ExactQuantitySchema },
  { additionalProperties: false },
);

export const OverviewSchema = Type.Object(
  {
    ledger_version: LedgerVersionSchema,
    reporting_asset: Type.Ref(AccountAssetSchema),
    positions: Type.Array(OverviewPositionSchema, {
      description:
        'Complete deterministic per-asset aggregate of all nonzero user asset and liability positions at ledger_version. This array is not paginated.',
    }),
    known_subtotal: OverviewPositionSchema,
    unvalued_positions: Type.Array(OverviewPositionSchema, {
      description:
        'Complete subset of nonzero positions outside the reporting asset. Every position remains explicitly unvalued; this array is not paginated.',
    }),
    valuation_complete: Type.Boolean(),
    recent_activity: Type.Array(
      Type.Object(
        {
          id: Type.String({ format: 'uuid' }),
          kind: Type.Union([
            Type.Literal('opening'),
            Type.Literal('expense'),
            Type.Literal('income'),
            Type.Literal('transfer'),
          ]),
          effective_date: Type.String({ format: 'date' }),
          account_ids: Type.Array(Type.String({ format: 'uuid' }), { minItems: 1, maxItems: 2 }),
          ledger_version: LedgerVersionSchema,
        },
        { additionalProperties: false },
      ),
      { maxItems: LIMITS.list.maximumPageSize },
    ),
  },
  { $id: 'Overview', additionalProperties: false },
);

export const OverviewQuerySchema = Type.Object(
  { activity_limit: Type.Optional(Type.String({ pattern: PAGE_SIZE_PATTERN })) },
  { additionalProperties: false },
);

export const AccountPageQuerySchema = Type.Object(
  {
    cursor: Type.Optional(Type.String({ pattern: IDENTIFIER_PATTERN })),
    limit: Type.Optional(Type.String({ pattern: PAGE_SIZE_PATTERN })),
  },
  { additionalProperties: false },
);

export const SpaceSchema = Type.Object(
  {
    id: Type.String({ format: 'uuid' }),
    name: Type.String({
      deprecated: true,
      description: 'Legacy label. Not displayed in the application.',
    }),
    timezone: Type.String({ description: 'IANA zone name. Independent of every locale.' }),
    default_locale: LocaleSchema,
    base_asset: Type.Ref(AssetSchema),
    created_at: Type.String({ format: 'date-time' }),
    updated_at: Type.String({ format: 'date-time' }),
  },
  {
    $id: 'Space',
    additionalProperties: false,
    description:
      'A financial space. Its interface language, default locale, timezone, and base reporting asset are independent settings.',
  },
);

/** Bounds are shape limits; which zone and which currency exist are domain rules. */
const SPACE_NAME_MAX_LENGTH = 80;
const TIMEZONE_MAX_LENGTH = 64;
const ASSET_CODE_MAX_LENGTH = 12;

export const SpaceListSchema = Type.Object(
  {
    spaces: Type.Array(Type.Ref(SpaceSchema)),
    next_cursor: Type.Union([Type.String(), Type.Null()], {
      description: 'Pass as `cursor` to read the next page. Null when this page is the last.',
    }),
  },
  { additionalProperties: false },
);

/**
 * A page size of 1 through the maximum §21.1 fixes, written as a pattern because query
 * values arrive as text and this server never coerces a value into the type it wanted.
 */
export const SpacePageQuerySchema = Type.Object(
  {
    cursor: Type.Optional(
      Type.String({
        pattern: IDENTIFIER_PATTERN,
        description: 'The `next_cursor` of the previous page.',
      }),
    ),
    limit: Type.Optional(
      Type.String({
        pattern: PAGE_SIZE_PATTERN,
        description: `How many spaces to return, from 1 to ${String(LIMITS.list.maximumPageSize)}.`,
      }),
    ),
  },
  { additionalProperties: false },
);

export const SpaceIdParamsSchema = Type.Object(
  { space_id: Type.String({ pattern: IDENTIFIER_PATTERN }) },
  { additionalProperties: false },
);

export const AccountIdParamsSchema = Type.Object(
  {
    space_id: Type.String({ pattern: IDENTIFIER_PATTERN }),
    account_id: Type.String({ pattern: IDENTIFIER_PATTERN }),
  },
  { additionalProperties: false },
);

export const PersonalAccessTokenIdParamsSchema = Type.Object(
  {
    space_id: Type.String({ pattern: IDENTIFIER_PATTERN }),
    token_id: Type.String({ pattern: IDENTIFIER_PATTERN }),
  },
  { additionalProperties: false },
);

export const IdempotencyHeadersSchema = Type.Object(
  {
    'idempotency-key': Type.String({
      minLength: 1,
      maxLength: 128,
      description:
        'Stable caller-chosen key. Reusing it for the identical authorized command returns the recorded result.',
    }),
  },
  { additionalProperties: true },
);

export const AccountAssetSelectionSchema = Type.Union([
  Type.Object(
    { id: Type.String({ pattern: IDENTIFIER_PATTERN }) },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      code: Type.String({ pattern: ASSET_CODE_PATTERN }),
      kind: Type.Union([Type.Literal('fiat'), Type.Literal('crypto')]),
      decimal_places: Type.Integer({ minimum: 0, maximum: 30 }),
      display_precision: Type.Integer({ minimum: 0, maximum: 30 }),
      network: Type.Union([Type.String({ pattern: ASSET_NETWORK_PATTERN }), Type.Null()]),
      contract_address: Type.Union([Type.String({ pattern: ASSET_CONTRACT_PATTERN }), Type.Null()]),
    },
    { additionalProperties: false },
  ),
]);

export const CreateAccountResultSchema = Type.Object(
  { account_id: Type.String({ format: 'uuid' }) },
  {
    $id: 'CreateAccountResult',
    additionalProperties: false,
    description:
      'The immutable ordinary-command result. Read the account resource for its current exact state.',
  },
);

export const CreateAccountRequestSchema = Type.Object(
  {
    service_id: Type.Optional(Type.String({ format: 'uuid' })),
    account_group: Type.Optional(AccountGroupSchema),
    name: Type.String({ maxLength: 80 }),
    account_type: Type.Union([Type.Literal('generic'), Type.Literal('cash'), Type.Literal('bank')]),
    accounting_role: Type.Union([Type.Literal('asset'), Type.Literal('liability')]),
    asset_policy: Type.Object(
      {
        kind: Type.Literal('single_asset'),
        asset: AccountAssetSelectionSchema,
      },
      { additionalProperties: false },
    ),
  },
  { additionalProperties: false },
);

export const UpdateSpaceRequestSchema = Type.Object(
  {
    base_asset_id: Type.Optional(Type.String({ format: 'uuid' })),
    name: Type.Optional(
      Type.String({
        maxLength: SPACE_NAME_MAX_LENGTH,
        deprecated: true,
        description: 'Legacy label. Not displayed in the application.',
      }),
    ),
    timezone: Type.Optional(Type.String({ maxLength: TIMEZONE_MAX_LENGTH })),
    default_locale: Type.Optional(LocaleSchema),
  },
  {
    additionalProperties: false,
    description:
      'Only named settings change. The base reporting asset must be a fiat asset or supported native BTC/ETH asset in this space; changing it never rewrites original amounts.',
  },
);

export const CreateSpaceRequestSchema = Type.Object(
  {
    name: Type.Optional(
      Type.String({
        maxLength: SPACE_NAME_MAX_LENGTH,
        deprecated: true,
        description: 'Legacy label. May be omitted; not displayed in the application.',
      }),
    ),
    timezone: Type.String({ maxLength: TIMEZONE_MAX_LENGTH }),
    default_locale: LocaleSchema,
    base_asset: Type.Object(
      { code: Type.String({ maxLength: ASSET_CODE_MAX_LENGTH }) },
      { additionalProperties: false },
    ),
  },
  { additionalProperties: false },
);

/**
 * The precondition a mutable resource requires.
 *
 * Declared so the contract, and the client generated from it, carry the header as part
 * of the operation rather than as something a caller has to know to add. It is
 * deliberately not in the schema's `required` list: a request without it must reach the
 * handler and be answered `428`, which is what the specification asks for, rather than
 * being turned into a shape error by the validator. Other headers are left alone.
 */
export const PreconditionHeadersSchema = Type.Object(
  {
    'if-match': Type.Optional(
      Type.String({
        description:
          "The resource's current entity tag. Required in effect: a request without it is answered 428, and one that names a version that is no longer current is answered 412.",
      }),
    ),
  },
  { additionalProperties: true },
);

/**
 * The entity tag a response issues, documented where a caller will look for it. The map
 * is keyed by header name: the document generator wraps each value in its own `schema`,
 * so nesting a second object schema here would emit headers called `type` and
 * `properties` instead of one called `ETag`.
 */
const RETRY_AFTER_HEADERS = {
  'Retry-After': {
    type: 'string',
    description:
      'Whole seconds to wait before retrying the unchanged command when it is still in progress.',
  },
} as const;

/** A Problem Details conflict that may identify a bounded in-progress retry. */
export function retryAfterProblemResponse(): object {
  return {
    content: { 'application/problem+json': { schema: Type.Ref(ProblemSchema) } },
    headers: RETRY_AFTER_HEADERS,
  };
}

const ENTITY_TAG_HEADERS = {
  ETag: {
    type: 'string',
    description: "The resource's current strong entity tag. Present it as If-Match to change it.",
  },
} as const;

/** A success response that also issues the tag a later precondition is built from. */
export function taggedResponse<T extends object>(schema: T): T & { headers: unknown } {
  return { ...schema, headers: ENTITY_TAG_HEADERS };
}

const SelectionIds = Type.String({
  maxLength: 1849,
  pattern:
    '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}(,[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}){0,49}$',
  description:
    'Comma-separated UUIDs, at most 50. OR within an inclusion list; AND across dimensions. Exclusions win. Category lists include descendants. Legacy single IDs add an AND restriction.',
});
const ReportSelectionProperties = {
  account_ids: Type.Optional(SelectionIds),
  exclude_account_ids: Type.Optional(SelectionIds),
  category_ids: Type.Optional(SelectionIds),
  exclude_category_ids: Type.Optional(SelectionIds),
  tag_ids: Type.Optional(SelectionIds),
  exclude_tag_ids: Type.Optional(SelectionIds),
};
const ReportSettingsSchema = Type.Object(
  {
    mode: Type.Union([Type.Literal('expense'), Type.Literal('income'), Type.Literal('cashflow')]),
    chart: Type.Union([Type.Literal('breakdown'), Type.Literal('trend'), Type.Literal('tags')]),
    presentation: Type.Union([
      Type.Literal('chart'),
      Type.Literal('table'),
      Type.Literal('matrix'),
    ]),
    interval: Type.Union([
      Type.Literal('day'),
      Type.Literal('week'),
      Type.Literal('month'),
      Type.Literal('quarter'),
      Type.Literal('year'),
    ]),
    sort: Type.Union([Type.Literal('largest'), Type.Literal('smallest'), Type.Literal('name')]),
    search: Type.String({ maxLength: 120 }),
    comparison: Type.Union([
      Type.Literal('off'),
      Type.Literal('previous'),
      Type.Literal('year'),
      Type.Literal('custom'),
    ]),
    elapsed: Type.Boolean(),
    show_all_categories: Type.Optional(
      Type.Boolean({ description: 'Show each category separately on spending and income charts.' }),
    ),
    compare_from: Type.Optional(Type.String({ format: 'date' })),
    compare_to: Type.Optional(Type.String({ format: 'date' })),
  },
  { additionalProperties: false },
);
const ReportPresetSchema = Type.Object(
  {
    id: Type.String({ format: 'uuid' }),
    space_id: Type.String({ format: 'uuid' }),
    name: Type.String({ minLength: 1, maxLength: 80, pattern: '\\S' }),
    period: Type.Union([
      Type.Literal('month'),
      Type.Literal('lastMonth'),
      Type.Literal('quarter'),
      Type.Literal('year'),
      Type.Literal('lastYear'),
      Type.Literal('last12'),
      Type.Literal('all'),
      Type.Literal('custom'),
    ]),
    asset_id: Type.Optional(Type.String({ format: 'uuid' })),
    settings: Type.Optional(ReportSettingsSchema),
    filters: Type.Object(
      {
        ...ReportSelectionProperties,
        account_id: Type.Optional(Type.String({ format: 'uuid' })),
        category_id: Type.Optional(Type.String({ format: 'uuid' })),
        tag_id: Type.Optional(Type.String({ format: 'uuid' })),
        person_id: Type.Optional(Type.String({ format: 'uuid' })),
        field_id: Type.Optional(Type.String({ format: 'uuid' })),
        option_id: Type.Optional(Type.String({ format: 'uuid' })),
        from: Type.Optional(Type.String({ format: 'date' })),
        to: Type.Optional(Type.String({ format: 'date' })),
      },
      { additionalProperties: false },
    ),
  },
  { additionalProperties: false },
);

const AccountAppearanceSchema = Type.Union(
  [
    Type.Object(
      {
        mode: Type.Union([Type.Literal('system'), Type.Literal('light'), Type.Literal('dark')]),
        theme: Type.Union([Type.Literal('leaf'), Type.Literal('indigo')]),
        layout: Type.Union([Type.Literal('journal'), Type.Literal('summary-first')]),
      },
      { additionalProperties: false },
    ),
    Type.Null(),
  ],
  {
    description:
      'Account-wide bundled appearance. Null uses this device’s fallback; omitted on updates preserves the current setting.',
  },
);

const BudgetBaselineSchema = Type.Optional(
  Type.Union([Type.Literal('even'), Type.Literal('payments'), Type.Null()]),
);
export const PreferencesSchema = Type.Object(
  {
    appearance: Type.Optional(AccountAppearanceSchema),
    budget_baseline: BudgetBaselineSchema,
    report_presets: Type.Optional(Type.Array(ReportPresetSchema, { maxItems: 30 })),
    transaction_itemization: Type.Optional(Type.Boolean({ default: false })),
    historical_rates: Type.Optional(Type.Boolean({ default: false })),
    fx_fees: Type.Optional(Type.Boolean({ default: false })),
    category_appearance: Type.Optional(Type.Boolean({ default: false })),
    quick_undo: Type.Optional(Type.Boolean({ default: false })),
    journal_url_state: Type.Optional(Type.Boolean({ default: false })),

    ui_locale: Type.Union([LocaleSchema, Type.Null()], {
      description: 'The stated interface language, or null when the browser decides.',
    }),
  },
  { additionalProperties: false },
);

export const UpdatePreferencesRequestSchema = Type.Object(
  {
    appearance: Type.Optional(AccountAppearanceSchema),
    budget_baseline: Type.Optional(Type.Union([Type.Literal('even'), Type.Literal('payments')])),
    report_presets: Type.Optional(Type.Array(ReportPresetSchema, { maxItems: 30 })),
    ui_locale: Type.Union([LocaleSchema, Type.Null()]),
    transaction_itemization: Type.Optional(Type.Boolean()),
    historical_rates: Type.Optional(Type.Boolean()),
    fx_fees: Type.Optional(Type.Boolean()),
    category_appearance: Type.Optional(Type.Boolean()),
    quick_undo: Type.Optional(Type.Boolean()),
    journal_url_state: Type.Optional(Type.Boolean()),
  },
  { additionalProperties: false },
);

export type CreateSpaceRequest = Static<typeof CreateSpaceRequestSchema>;
export type CreateAccountRequest = Static<typeof CreateAccountRequestSchema>;
export type AccountOpeningCommandRequest = Static<typeof AccountOpeningCommandSchema>;
export type CommitAccountOpeningRequest = Static<typeof CommitAccountOpeningRequestSchema>;
export type CreateCategoryRequest = Static<typeof CreateCategoryRequestSchema>;
export type TransactionCommandRequest = Static<typeof TransactionCommandSchema>;
export type CommitTransactionRequest = Static<typeof CommitTransactionRequestSchema>;
export type TransferCommandRequest = Static<typeof TransferCommandSchema>;
export type CommitTransferRequest = Static<typeof CommitTransferRequestSchema>;
export type UpdatePreferencesRequest = Static<typeof UpdatePreferencesRequestSchema>;
export type UpdateSpaceRequest = Static<typeof UpdateSpaceRequestSchema>;

export type BootstrapRequest = Static<typeof BootstrapRequestSchema>;
export type LoginRequest = Static<typeof LoginRequestSchema>;

/**
 * The schemas every route registration shares, so the document describes one `Problem`
 * and one `User` instead of repeating them per status.
 */
export const SHARED_SCHEMAS = [
  FieldIssueSchema,
  ProblemSchema,
  UserSchema,
  AssetSchema,
  AccountAssetSchema,
  AccountSchema,
  AccountOpeningCommandSchema,
  AccountBalanceSchema,
  AccountOpeningPreviewSchema,
  CommitAccountOpeningResultSchema,
  CategorySchema,
  TransactionCommandSchema,
  TransactionAccountLegSchema,
  TransactionCategoryLegSchema,
  TransactionPreviewSchema,
  ItemizedTransactionPreviewSchema,
  CommitTransactionResultSchema,
  CurrentTransactionSchema,
  TransferCommandSchema,
  TransferPreviewSchema,
  FeeTransferPreviewSchema,
  CommitTransferResultSchema,
  CurrentTransferSchema,
  OverviewSchema,
  PersonalAccessTokenSchema,
  CreateAccountResultSchema,
  SpaceSchema,
] as const;

/** Declares the Problem Details media type for each status an operation can answer. */
export function problemResponses(...statuses: readonly number[]): Record<number, unknown> {
  return Object.fromEntries(
    statuses.map((status) => [
      status,
      { content: { 'application/problem+json': { schema: Type.Ref(ProblemSchema) } } },
    ]),
  );
}

export const JournalQuerySchema = Type.Object(
  {
    ...ReportSelectionProperties,
    report_tag_id: Type.Optional(
      Type.String({
        format: 'uuid',
        description: 'Require this tag in addition to all other selection filters.',
      }),
    ),
    report_untagged: Type.Optional(
      Type.Boolean({ description: 'True selects operations without any tags.' }),
    ),
    report_flows: Type.Optional(
      Type.Boolean({
        description:
          'Restrict drilldown to posted income/expense allocations and transfer fees; selected category allocations and user-account legs must match together. Rows and journal summaries remain complete source operations within the account scope, not allocation totals; use report-analysis for cell amounts.',
      }),
    ),
    value_summary: Type.Optional(Type.Boolean()),
    ledger_version: Type.Optional(LedgerVersionSchema),
    selection_version: Type.Optional(Type.String({ pattern: '^[0-9a-f]{64}$' })),
    state: Type.Optional(Type.Union([Type.Literal('posted'), Type.Literal('deleted')])),
    limit: Type.Optional(Type.String({ pattern: PAGE_SIZE_PATTERN })),
    cursor: Type.Optional(
      Type.String({
        pattern:
          '^\\d{4}-\\d{2}-\\d{2}:[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$',
      }),
    ),
    account_id: Type.Optional(Type.String({ format: 'uuid' })),
    asset_id: Type.Optional(Type.String({ format: 'uuid' })),
    budget_id: Type.Optional(
      Type.String({
        format: 'uuid',
        description:
          'Exact saved monthly budget category scope; requires budgets:read and budget plugin access.',
      }),
    ),
    budget_category_id: Type.Optional(
      Type.String({
        format: 'uuid',
        description:
          'Active budget root, together with budget_year; resolves each month’s frozen membership.',
      }),
    ),
    budget_year: Type.Optional(Type.String({ pattern: '^(?!0000)\\d{4}$' })),
    category_id: Type.Optional(Type.String({ format: 'uuid' })),
    include_subcategories: Type.Optional(Type.Boolean()),
    uncategorized: Type.Optional(
      Type.Boolean({
        description:
          'True selects expense/income entries without any category allocation. False requires an allocation.',
      }),
    ),
    include_transfer_fees: Type.Optional(
      Type.Boolean({
        description:
          'With kind=expense, also select linked transfer fees. Transfer principal remains excluded from expense totals.',
      }),
    ),
    from: Type.Optional(Type.String({ format: 'date' })),
    to: Type.Optional(Type.String({ format: 'date' })),
    kind: Type.Optional(
      Type.Union([
        Type.Literal('opening'),
        Type.Literal('expense'),
        Type.Literal('income'),
        Type.Literal('transfer'),
      ]),
    ),
    ...HouseholdFilters,
    tag_id: Type.Optional(Type.String({ format: 'uuid' })),
    tag: Type.Optional(Type.String({ minLength: 1, maxLength: 80 })),
    search: Type.Optional(Type.String({ maxLength: 200 })),
    merchant: Type.Optional(
      Type.String({
        maxLength: 200,
        description: 'Case-insensitive literal substring of the operation merchant.',
      }),
    ),
    comment: Type.Optional(
      Type.String({
        maxLength: 200,
        description: 'Case-insensitive literal substring of the operation comment.',
      }),
    ),
    participant_id: Type.Optional(
      Type.String({
        format: 'uuid',
        description: 'Operation participant, independent of account ownership (person_id).',
      }),
    ),
    amount_min: Type.Optional(
      Type.String({
        maxLength: 110,
        pattern: '^(?:0|[1-9][0-9]*(?:\\.[0-9]*[1-9])?|0\\.[0-9]*[1-9])$',
        description:
          'Inclusive minimum absolute net user-account leg amount. Requires asset_id and exact asset precision.',
      }),
    ),
    amount_max: Type.Optional(
      Type.String({
        maxLength: 110,
        pattern: '^(?:0|[1-9][0-9]*(?:\\.[0-9]*[1-9])?|0\\.[0-9]*[1-9])$',
        description:
          'Inclusive maximum absolute net user-account leg amount. Requires asset_id and must be at least amount_min.',
      }),
    ),
    order: Type.Optional(Type.Union([Type.Literal('asc'), Type.Literal('desc')])),
    summary_cursor: Type.Optional(Type.String({ format: 'uuid' })),
  },
  { additionalProperties: false },
);
export const JournalListSchema = Type.Object(
  {
    ledger_version: LedgerVersionSchema,
    selection_version: Type.String({ pattern: '^[0-9a-f]{64}$' }),
    operations: Type.Array(
      Type.Object(
        {
          fee: Type.Optional(Type.Union([TransferFeeSchema, Type.Null()])),
          id: Type.String({ format: 'uuid' }),
          revision_id: Type.String({ format: 'uuid' }),
          state: Type.Union([Type.Literal('posted'), Type.Literal('deleted')]),
          kind: Type.Union([
            Type.Literal('opening'),
            Type.Literal('expense'),
            Type.Literal('income'),
            Type.Literal('transfer'),
          ]),
          effective_date: Type.String({ format: 'date' }),
          merchant: Type.Optional(Type.Union([Type.String({ maxLength: 2000 }), Type.Null()])),
          comment: Type.Union([Type.String(), Type.Null()]),
          category: Type.Union([
            Type.Object(
              {
                id: Type.String({ format: 'uuid' }),
                name: Type.String(),
                icon: CategoryAppearanceProperties.icon,
                color: CategoryAppearanceProperties.color,
              },
              { additionalProperties: false },
            ),
            Type.Null(),
          ]),
          participant: Type.Optional(
            Type.Union([
              Type.Object(
                { id: Type.String({ pattern: IDENTIFIER_PATTERN }), name: Type.String() },
                { additionalProperties: false },
              ),
              Type.Null(),
            ]),
          ),
          custom_fields: Type.Optional(FieldValuesSchema),
          items: Type.Optional(TransactionItemsSchema),
          tags: Type.Array(Type.String()),
          budget_amounts: Type.Optional(
            Type.Array(
              Type.Object({ asset: Type.Ref(AccountAssetSchema), quantity: ExactQuantitySchema }),
            ),
          ),
          legs: Type.Array(
            Type.Object(
              {
                account_id: Type.String({ format: 'uuid' }),
                account_name: Type.String(),
                account_icon_url: AccountSchema.properties.icon_url,
                asset: Type.Ref(AccountAssetSchema),
                quantity: ExactQuantitySchema,
              },
              { additionalProperties: false },
            ),
          ),
        },
        { additionalProperties: false },
      ),
      { maxItems: LIMITS.list.maximumPageSize },
    ),
    next_cursor: Type.Union([Type.String(), Type.Null()]),
    summary: Type.Array(
      Type.Object(
        {
          asset: Type.Ref(AccountAssetSchema),
          opening: ExactQuantitySchema,
          change: ExactQuantitySchema,
          closing: ExactQuantitySchema,
          archived_accounts: Type.Optional(Type.String({ pattern: '^[0-9]+$' })),
          archived_closing: Type.Optional(ExactQuantitySchema),
          matching_change: ExactQuantitySchema,
          income: ExactQuantitySchema,
          expense: ExactQuantitySchema,
        },
        { additionalProperties: false },
      ),
      { maxItems: 50 },
    ),
    summary_next_cursor: Type.Union([Type.String({ format: 'uuid' }), Type.Null()]),
    valued_summary: Type.Optional(
      Type.Object(
        {
          asset: Type.Ref(AccountAssetSchema),
          closing: ExactQuantitySchema,
          income: ExactQuantitySchema,
          expense: ExactQuantitySchema,
          valuation_complete: Type.Boolean(),
        },
        { additionalProperties: false },
      ),
    ),
  },
  { additionalProperties: false },
);

export const TagListSchema = Type.Object(
  {
    tags: Type.Array(
      Type.Object(
        {
          version: Type.Optional(Type.Integer({ minimum: 1 })),
          archived: Type.Optional(Type.Boolean()),
          id: Type.String({ format: 'uuid' }),
          name: Type.String(),
        },
        { additionalProperties: false },
      ),
      { maxItems: 200 },
    ),
    next_cursor: Type.Union([Type.String({ format: 'uuid' }), Type.Null()]),
  },
  { additionalProperties: false },
);

const CorrectionIdentity = {
  entry_id: Type.String({ format: 'uuid' }),
  expected_revision_id: Type.String({ format: 'uuid' }),
};
export const JournalCorrectionCommandSchema = Type.Union(
  [
    Type.Object(
      {
        ...CorrectionIdentity,
        action: Type.Literal('edit'),
        transaction: Type.Ref(TransactionCommandSchema),
      },
      { additionalProperties: false },
    ),
    Type.Object(
      {
        ...CorrectionIdentity,
        action: Type.Literal('edit'),
        transfer: Type.Ref(TransferCommandSchema),
      },
      { additionalProperties: false },
    ),
    Type.Object(
      { ...CorrectionIdentity, action: Type.Literal('delete') },
      { additionalProperties: false },
    ),
    Type.Object(
      {
        ...CorrectionIdentity,
        action: Type.Literal('restore'),
        restore_revision_id: Type.String({ format: 'uuid' }),
      },
      { additionalProperties: false },
    ),
  ],
  {
    description:
      'A complete financial replacement or posting-free deletion, with an expected current revision. Omitted edit metadata is preserved exactly, including imported values beyond manual entry limits. Restore copies a selected posted historical snapshot into a new revision; opening corrections belong to account configuration.',
  },
);
export type JournalCorrectionBody = Static<typeof JournalCorrectionCommandSchema>;
export const CommitJournalCorrectionSchema = Type.Object(
  {
    command: JournalCorrectionCommandSchema,
    receipt: Type.String({
      pattern: CORRECTION_RECEIPT_PATTERN,
      maxLength: CORRECTION_RECEIPT_MAX_LENGTH,
    }),
  },
  { additionalProperties: false },
);
export const JournalCorrectionPreviewSchema = Type.Object(
  {
    fee_category_name: Type.Optional(Type.Union([Type.String(), Type.Null()])),
    source_exchange_quantity: Type.Optional(ExactQuantitySchema),
    source_debit_quantity: Type.Optional(ExactQuantitySchema),
    execution_rate: Type.Optional(Type.Union([ExecutionRateSchema, Type.Null()])),
    fee: Type.Optional(Type.Union([TransferFeeSchema, Type.Null()])),
    items: Type.Optional(TransactionItemsSchema),
    category_allocations: Type.Optional(CategoryAllocationsSchema),
    action: Type.Union([Type.Literal('edit'), Type.Literal('delete'), Type.Literal('restore')]),
    entry_id: Type.String({ format: 'uuid' }),
    expected_revision_id: Type.String({ format: 'uuid' }),
    balance_changes: Type.Array(
      Type.Object(
        {
          account_id: Type.String({ format: 'uuid' }),
          asset_id: Type.String({ format: 'uuid' }),
          asset_code: Type.String(),
          asset_display_label: Type.Optional(Type.String({ maxLength: 120 })),
          before: ExactQuantitySchema,
          change: ExactQuantitySchema,
          after: ExactQuantitySchema,
        },
        { additionalProperties: false },
      ),
      { maxItems: 4 },
    ),
    receipt: Type.String({
      pattern: CORRECTION_RECEIPT_PATTERN,
      maxLength: CORRECTION_RECEIPT_MAX_LENGTH,
    }),
    receipt_expires_at: Type.String({ format: 'date-time' }),
  },
  { additionalProperties: false },
);
export const JournalHistoryParamsSchema = Type.Object(
  {
    space_id: Type.String({ pattern: IDENTIFIER_PATTERN }),
    entry_id: Type.String({ pattern: IDENTIFIER_PATTERN }),
  },
  { additionalProperties: false },
);
export const JournalHistoryQuerySchema = Type.Object(
  {
    limit: Type.Optional(Type.String({ pattern: '^(?:[1-9]|1[0-9]|20)$' })),
    cursor: Type.Optional(Type.String({ pattern: '^[1-9][0-9]{0,9}$' })),
  },
  { additionalProperties: false },
);
export const JournalHistorySchema = Type.Object(
  {
    current_revision_id: Type.String({ format: 'uuid' }),
    origin: Type.Union([Type.Literal('manual'), Type.Literal('api'), Type.Literal('import')]),
    next_cursor: Type.Union([Type.Integer({ minimum: 1 }), Type.Null()]),
    revisions: Type.Array(
      Type.Object(
        {
          fee_asset: Type.Optional(Type.Union([Type.Ref(AccountAssetSchema), Type.Null()])),
          fee_category_name: Type.Optional(Type.Union([Type.String(), Type.Null()])),
          fee: Type.Optional(Type.Union([TransferFeeSchema, Type.Null()])),
          id: Type.String({ format: 'uuid' }),
          revision_id: Type.String({ format: 'uuid' }),
          revision_number: Type.Integer({ minimum: 1 }),
          previous_revision_id: Type.Union([Type.String({ format: 'uuid' }), Type.Null()]),
          action: Type.Union([
            Type.Literal('create'),
            Type.Literal('edit'),
            Type.Literal('delete'),
            Type.Literal('restore'),
          ]),
          state: Type.Union([Type.Literal('posted'), Type.Literal('deleted')]),
          kind: Type.Union([
            Type.Literal('opening'),
            Type.Literal('expense'),
            Type.Literal('income'),
            Type.Literal('transfer'),
          ]),
          effective_date: Type.String({ format: 'date' }),
          committed_at: Type.String({ format: 'date-time' }),
          category_name: Type.Union([Type.String(), Type.Null()]),
          category_id: Type.Union([Type.String({ format: 'uuid' }), Type.Null()]),
          merchant: Type.Optional(Type.Union([Type.String({ maxLength: 2000 }), Type.Null()])),
          comment: Type.Union([Type.String(), Type.Null()]),
          participant: Type.Optional(
            Type.Union([
              Type.Object(
                { id: Type.String({ pattern: IDENTIFIER_PATTERN }), name: Type.String() },
                { additionalProperties: false },
              ),
              Type.Null(),
            ]),
          ),
          custom_fields: Type.Optional(FieldValuesSchema),
          items: Type.Optional(TransactionItemsSchema),
          tags: Type.Array(
            Type.Object(
              { id: Type.String({ format: 'uuid' }), name: Type.String() },
              { additionalProperties: false },
            ),
          ),
          legs: Type.Array(
            Type.Object(
              {
                account_id: Type.String({ format: 'uuid' }),
                account_name: Type.String(),
                asset: Type.Ref(AccountAssetSchema),
                quantity: ExactQuantitySchema,
              },
              { additionalProperties: false },
            ),
            { maxItems: 2 },
          ),
        },
        { additionalProperties: false },
      ),
      { maxItems: 20 },
    ),
  },
  { additionalProperties: false },
);

export const ReferencePageQuerySchema = Type.Object(
  {
    ...AccountPageQuerySchema.properties,
    state: Type.Optional(Type.Union([Type.Literal('active'), Type.Literal('archived')])),
    search: Type.Optional(Type.String({ maxLength: 120 })),
  },
  { additionalProperties: false },
);

export const CategoryPageQuerySchema = Type.Object(
  {
    ...ReferencePageQuerySchema.properties,
    direction: Type.Optional(Type.Union([Type.Literal('expense'), Type.Literal('income')])),
    roots_only: Type.Optional(Type.Boolean()),
    parent_id: Type.Optional(Type.String({ format: 'uuid' })),
    order: Type.Optional(
      Type.Union([Type.Literal('id'), Type.Literal('manual'), Type.Literal('alphabetical')]),
    ),
  },
  { additionalProperties: false },
);

const PeriodReportTotalsSchema = Type.Object(
  {
    opening: ExactQuantitySchema,
    change: ExactQuantitySchema,
    closing: ExactQuantitySchema,
    income: ExactQuantitySchema,
    expense: ExactQuantitySchema,
  },
  { additionalProperties: false },
);
export const PeriodReportQuerySchema = Type.Object(
  {
    asset_id: Type.String({ format: 'uuid' }),
    account_id: Type.Optional(Type.String({ format: 'uuid' })),
    category_id: Type.Optional(Type.String({ format: 'uuid' })),
    include_subcategories: Type.Optional(Type.Boolean()),
    ...HouseholdFilters,
    tag_id: Type.Optional(Type.String({ format: 'uuid' })),
    from: Type.Optional(Type.String({ format: 'date' })),
    to: Type.Optional(Type.String({ format: 'date' })),
    group: Type.Union([Type.Literal('categories'), Type.Literal('months')]),
    cursor: Type.Optional(Type.String({ maxLength: 36 })),
    ledger_version: Type.Optional(LedgerVersionSchema),
  },
  { additionalProperties: false },
);
export const PeriodReportSchema = Type.Object(
  {
    asset: Type.Ref(AccountAssetSchema),
    ledger_version: LedgerVersionSchema,
    totals: PeriodReportTotalsSchema,
    categories: Type.Array(
      Type.Object(
        { id: Type.String({ format: 'uuid' }), name: Type.String(), expense: ExactQuantitySchema },
        { additionalProperties: false },
      ),
      { maxItems: 50 },
    ),
    months: Type.Array(
      Type.Object(
        {
          month: Type.String({ pattern: '^\\d{4}-\\d{2}$' }),
          income: ExactQuantitySchema,
          expense: ExactQuantitySchema,
          change: ExactQuantitySchema,
          closing: ExactQuantitySchema,
        },
        { additionalProperties: false },
      ),
      { maxItems: 50 },
    ),
    next_cursor: Type.Union([Type.String(), Type.Null()]),
  },
  { additionalProperties: false },
);
export const JournalExportQuerySchema = Type.Object(
  {
    ...Type.Omit(JournalQuerySchema, [
      'summary_cursor',
      'value_summary',
      'account_ids',
      'exclude_account_ids',
      'category_ids',
      'tag_ids',
      'exclude_tag_ids',
      'report_flows',
      'report_tag_id',
      'report_untagged',
    ]).properties,
    limit: Type.Optional(Type.String({ pattern: '^(?:[1-9][0-9]{0,2}|1000)$' })),
    ledger_version: Type.Optional(LedgerVersionSchema),
    selection_version: Type.Optional(Type.String({ pattern: '^[0-9a-f]{64}$' })),
  },
  { additionalProperties: false },
);
export const JournalExportSchema = Type.Object(
  {
    operations: Type.Array(JournalListSchema.properties.operations.items, { maxItems: 1000 }),
    next_cursor: JournalListSchema.properties.next_cursor,
    ledger_version: LedgerVersionSchema,
    selection_version: Type.String({ pattern: '^[0-9a-f]{64}$' }),
  },
  { additionalProperties: false },
);

export const ReferenceQuoteSchema = Type.Object({
  rate: Type.String(),
  date: Type.String({ format: 'date' }),
  source: Type.String(),
  inverse: Type.Optional(Type.Boolean()),
  basis: Type.Optional(
    Type.Object(
      {
        numerator: Type.String({ pattern: '^[1-9][0-9]{0,199}$' }),
        denominator: Type.String({ pattern: '^[1-9][0-9]{0,199}$' }),
      },
      { additionalProperties: false },
    ),
  ),
});
export const RateSourceSchema = Type.Union([
  Type.Literal('automatic'),
  Type.Literal('frankfurter'),
  Type.Literal('google'),
  Type.Literal('coinbase'),
  Type.Literal('manual'),
]);
export const ValuationSchema = Type.Object({
  asset: Type.Ref(AccountAssetSchema),
  date: Type.String({ format: 'date' }),
  rates: Type.Array(
    Type.Object({
      asset: Type.Ref(AccountAssetSchema),
      quote: Type.Union([ReferenceQuoteSchema, Type.Null()]),
      pricing_code: Type.String(),
      configuration: Type.Object({
        source: RateSourceSchema,
        version: Type.Integer({ minimum: 1 }),
        quote_asset_id: Type.Union([Type.String({ format: 'uuid' }), Type.Null()]),
        rate: Type.Union([Type.String(), Type.Null()]),
        observed_at: Type.Union([Type.String({ format: 'date-time' }), Type.Null()]),
      }),
    }),
  ),
});
export const AnalysisQuerySchema = Type.Object(
  {
    ...ReportSelectionProperties,
    compare_from: Type.Optional(Type.String({ format: 'date' })),
    compare_to: Type.Optional(Type.String({ format: 'date' })),
    asset_id: Type.Optional(Type.String({ format: 'uuid' })),
    account_id: Type.Optional(Type.String({ format: 'uuid' })),
    category_id: Type.Optional(Type.String({ format: 'uuid' })),
    include_subcategories: Type.Optional(Type.Boolean()),
    ...HouseholdFilters,
    tag_id: Type.Optional(Type.String({ format: 'uuid' })),
    from: Type.Optional(Type.String({ format: 'date' })),
    to: Type.Optional(Type.String({ format: 'date' })),
  },
  { additionalProperties: false },
);
const TagExpenseSchema = Type.Array(
  Type.Object({
    id: Type.Union([Type.String({ format: 'uuid' }), Type.Null()]),
    name: Type.Union([Type.String(), Type.Null()]),
    expense: Type.Union([ExactQuantitySchema, Type.Null()]),
    incomplete: Type.Boolean(),
  }),
  { maxItems: 50 },
);
export const AnalysisSchema = Type.Object({
  grouping_snapshot: Type.Optional(Type.String({ pattern: '^[0-9a-f]{64}$' })),
  valuation_snapshot: Type.Optional(Type.String({ pattern: '^[0-9a-f]{64}$' })),
  category_months: Type.Optional(
    Type.Array(
      Type.Object({
        category_id: Type.String({ format: 'uuid' }),
        month: Type.String(),
        income: ExactQuantitySchema,
        expense: ExactQuantitySchema,
      }),
    ),
  ),
  comparison: Type.Optional(
    Type.Object({
      from: Type.String({ format: 'date' }),
      to: Type.String({ format: 'date' }),
      grouping_snapshot: Type.Optional(Type.String({ pattern: '^[0-9a-f]{64}$' })),
      valuation_snapshot: Type.Optional(Type.String({ pattern: '^[0-9a-f]{64}$' })),
      totals: Type.Object({
        income: ExactQuantitySchema,
        expense: ExactQuantitySchema,
        net: ExactQuantitySchema,
      }),
      categories: Type.Array(
        Type.Object({
          id: Type.String({ format: 'uuid' }),
          name: Type.String(),
          income: ExactQuantitySchema,
          expense: ExactQuantitySchema,
        }),
      ),
      days: Type.Array(
        Type.Object({
          date: Type.String({ format: 'date' }),
          income: ExactQuantitySchema,
          expense: ExactQuantitySchema,
        }),
      ),
      months: Type.Array(
        Type.Object({
          month: Type.String(),
          income: ExactQuantitySchema,
          expense: ExactQuantitySchema,
        }),
      ),
      category_months: Type.Array(
        Type.Object({
          category_id: Type.String({ format: 'uuid' }),
          month: Type.String(),
          income: ExactQuantitySchema,
          expense: ExactQuantitySchema,
        }),
      ),
      unvalued_assets: Type.Array(Type.Ref(AccountAssetSchema)),
    }),
  ),
  asset: Type.Ref(AccountAssetSchema),
  date: Type.String({ format: 'date' }),
  ledger_version: LedgerVersionSchema,
  totals: Type.Object({
    income: ExactQuantitySchema,
    expense: ExactQuantitySchema,
    net: ExactQuantitySchema,
  }),
  categories: Type.Array(
    Type.Object({
      id: Type.String({ format: 'uuid' }),
      name: Type.String(),
      income: ExactQuantitySchema,
      expense: ExactQuantitySchema,
    }),
  ),
  months: Type.Array(
    Type.Object({
      month: Type.String(),
      income: ExactQuantitySchema,
      expense: ExactQuantitySchema,
    }),
  ),
  days: Type.Array(
    Type.Object({
      date: Type.String({ format: 'date' }),
      income: ExactQuantitySchema,
      expense: ExactQuantitySchema,
    }),
  ),
  unvalued_assets: Type.Array(Type.Ref(AccountAssetSchema)),
  rates: Type.Array(
    Type.Intersect([Type.Object({ asset: Type.Ref(AccountAssetSchema) }), ReferenceQuoteSchema]),
  ),
});

export const ReportTagQuerySchema = Type.Object(
  {
    ...Type.Pick(AnalysisQuerySchema, [
      'account_ids',
      'exclude_account_ids',
      'category_ids',
      'exclude_category_ids',
      'tag_ids',
      'exclude_tag_ids',
      'asset_id',
      'account_id',
      'category_id',
      'include_subcategories',
      'person_id',
      'field_id',
      'option_id',
      'tag_id',
      'from',
      'to',
    ]).properties,
    tag_cursor: Type.Optional(Type.String({ format: 'uuid' })),
    tag_snapshot: Type.Optional(Type.String({ pattern: '^[0-9a-f]{64}$' })),
    report_valuation_snapshot: Type.Optional(Type.String({ pattern: '^[0-9a-f]{64}$' })),
  },
  { additionalProperties: false },
);
export const ReportTagSchema = Type.Object({
  asset: Type.Ref(AccountAssetSchema),
  tag_expenses: TagExpenseSchema,
  tag_next_cursor: Type.Union([Type.String({ format: 'uuid' }), Type.Null()]),
  tag_snapshot: Type.String({ pattern: '^[0-9a-f]{64}$' }),
});

export const ReportOperationsQuerySchema = Type.Object(
  {
    ...Type.Pick(AnalysisQuerySchema, [
      'account_ids',
      'exclude_account_ids',
      'category_ids',
      'exclude_category_ids',
      'tag_ids',
      'exclude_tag_ids',
      'asset_id',
      'account_id',
      'category_id',
      'include_subcategories',
      'person_id',
      'field_id',
      'option_id',
      'tag_id',
      'from',
      'to',
    ]).properties,
    report_tag_id: Type.Optional(Type.String({ format: 'uuid' })),
    report_untagged: Type.Optional(Type.Boolean()),
    report_other: Type.Optional(
      Type.Boolean({
        description:
          'Restrict to the chart’s valued positive categories after its first eight categories.',
      }),
    ),
    report_other_snapshot: Type.Optional(Type.String({ pattern: '^[0-9a-f]{64}$' })),
    report_valuation_snapshot: Type.Optional(Type.String({ pattern: '^[0-9a-f]{64}$' })),
    order_by: Type.Optional(Type.Union([Type.Literal('date'), Type.Literal('amount')])),
    kind: Type.Optional(Type.Union([Type.Literal('expense'), Type.Literal('income')])),
    order: Type.Optional(Type.Union([Type.Literal('asc'), Type.Literal('desc')])),
    limit: Type.Optional(Type.String({ pattern: '^(?:[1-9]|[1-4][0-9]|50)$' })),
    cursor: Type.Optional(
      Type.String({
        maxLength: 600,
        pattern:
          '^(?:(?:u|0|[1-9][0-9]{0,500})~\\d{4}-\\d{2}-\\d{2}~|\\d{4}-\\d{2}-\\d{2}:)[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$',
      }),
    ),
    ledger_version: Type.Optional(LedgerVersionSchema),
    selection_version: Type.Optional(Type.String({ pattern: '^[0-9a-f]{64}$' })),
  },
  { additionalProperties: false },
);
export const ReportOperationsSchema = Type.Object({
  ledger_version: LedgerVersionSchema,
  selection_version: Type.String({ pattern: '^[0-9a-f]{64}$' }),
  operations: JournalListSchema.properties.operations,
  amounts: Type.Array(
    Type.Object({
      id: Type.String({ format: 'uuid' }),
      amount: Type.Union([ExactQuantitySchema, Type.Null()]),
    }),
  ),
  next_cursor: Type.Union([Type.String(), Type.Null()]),
});
