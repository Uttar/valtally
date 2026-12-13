import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

import { beforeAll, describe, expect, it } from 'vitest';

import {
  PAT_CREDENTIAL_LENGTH,
  PAT_CREDENTIAL_PATTERN,
  PAT_PUBLIC_PREFIX_LENGTH,
  PAT_PUBLIC_PREFIX_PATTERN,
} from '../access/personal-access-token.js';
import {
  OPENING_RECEIPT_MAX_LENGTH,
  OPENING_RECEIPT_PATTERN,
} from '../commands/opening-receipt.js';
import { OPENING_QUANTITY_MAX_LENGTH, OPENING_QUANTITY_PATTERN } from '../ledger/opening-amount.js';

/**
 * Properties the committed public contract must hold whatever the generator produces.
 * Parity between this document and the running server is proven separately, by
 * regenerating it and comparing bytes.
 */

const DOCUMENT = fileURLToPath(new URL('../../../../openapi/valtally-v1.json', import.meta.url));
const CLIENT = fileURLToPath(
  new URL('../../../web/src/api/generated/valtally.ts', import.meta.url),
);

/** Operations that require a precondition, and therefore must document one. */
const CONDITIONAL_OPERATIONS = ['updatePreferences', 'updateSpaceSettings'];

/** Operations that answer with the entity tag a precondition is built from. */
const TAG_ISSUING_OPERATIONS = [
  'getPreferences',
  'updatePreferences',
  'getSpace',
  'updateSpaceSettings',
];

interface Parameter {
  readonly name?: string;
  readonly in?: string;
  readonly description?: string;
  readonly schema?: JsonSchema;
}

interface Response {
  readonly content?: Readonly<Record<string, { readonly schema?: JsonSchema }>>;
  readonly headers?: Readonly<Record<string, { readonly description?: string }>>;
}

interface Operation {
  readonly requestBody?: Response;
  readonly operationId?: string;
  readonly summary?: string;
  readonly description?: string;
  readonly parameters?: readonly Parameter[];
  readonly responses?: Readonly<Record<string, Response>>;
  readonly security?: readonly Readonly<Record<string, readonly string[]>>[];
}

interface JsonSchema {
  readonly $ref?: string;
  readonly type?: string;
  readonly enum?: readonly unknown[];
  readonly const?: unknown;
  readonly format?: string;
  readonly required?: readonly string[];
  readonly properties?: Readonly<Record<string, JsonSchema>>;
  readonly items?: JsonSchema;
  readonly anyOf?: readonly JsonSchema[];
  readonly pattern?: string;
  readonly minLength?: number;
  readonly maxLength?: number;
  readonly minimum?: number;
  readonly maximum?: number;
  readonly minItems?: number;
  readonly maxItems?: number;
}

interface Document {
  readonly openapi?: string;
  readonly info?: { readonly title?: string; readonly version?: string };
  readonly tags?: readonly { readonly name?: string }[];
  readonly components?: {
    readonly schemas?: Readonly<Record<string, JsonSchema>>;
    readonly securitySchemes?: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
  };
  readonly paths?: Readonly<Record<string, Readonly<Record<string, Operation>>>>;
}

let raw: string;
let client: string;
let document: Document;

function operationNamed(operationId: string): Operation {
  const found = operations().find(({ operation }) => operation.operationId === operationId);
  if (found === undefined) {
    throw new Error(`the document describes no operation called ${operationId}`);
  }
  return found.operation;
}

function headerNames(operation: Operation, place: string): string[] {
  return (operation.parameters ?? [])
    .filter((parameter) => parameter.in === place)
    .map((parameter) => (parameter.name ?? '').toLowerCase());
}

/** Every operation in the document, paired with the path and method it belongs to. */
function operations(): { path: string; method: string; operation: Operation }[] {
  return Object.entries(document.paths ?? {}).flatMap(([path, methods]) =>
    Object.entries(methods).map(([method, operation]) => ({ path, method, operation })),
  );
}

beforeAll(async () => {
  raw = await readFile(DOCUMENT, 'utf8');
  client = await readFile(CLIENT, 'utf8');
  document = JSON.parse(raw) as Document;
});

describe('the committed OpenAPI document', () => {
  it('is an OpenAPI 3.1 document for this API version', () => {
    expect(document.openapi?.startsWith('3.1')).toBe(true);
    expect(document.info?.title).toBe('Valtally');
    expect(document.info?.version).toBe('v1');
  });

  it('describes exactly the operations this release exposes', () => {
    const identifiers = operations()
      .map(({ operation }) => operation.operationId)
      .sort();

    // Stated in full, so an operation cannot be removed or renamed without this
    // failing. Changes within v1 are additive, and this list is where that is enforced.
    expect(identifiers).toEqual([
      'acceptSpaceInvitation',
      'appendImportCandidates',
      'applyBankHistory',
      'applyCryptoReview',
      'authorizeMcpClient',
      'bootstrapOwner',
      'calculateHistoricalValuation',
      'cancelImportDraft',
      'cancelPayerSubscription',
      'cancelSpaceSubscription',
      'changeSpaceSubscriptionInterval',
      'commitAccountOpening',
      'commitFeeTransfer',
      'commitImportPromotion',
      'commitItemizedTransaction',
      'commitJournalCorrection',
      'commitJournalCorrectionBatch',
      'commitTransaction',
      'commitTransfer',
      'completeBankAuthorization',
      'completeIdentitySignIn',
      'connectAiClient',
      'createAccount',
      'createBankHistory',
      'createBankProviderCredential',
      'createCategory',
      'createCryptoConnection',
      'createFundedDebt',
      'createImportDraft',
      'createImportSession',
      'createPriceObservation',
      'createPropertyObject',
      'createSpace',
      'createWalletAccount',
      'deleteCurrentAccount',
      'deleteDebt',
      'deleteUnusedAccount',
      'exportJournal',
      'failImportDraft',
      'fetchBankHistoryPage',
      'finalizeImportDraft',
      'getAccount',
      'getAccountBalance',
      'getAccountBalances',
      'getAccountBilling',
      'getAccountDeletionAvailability',
      'getAccountEditability',
      'getAccountGroupSummary',
      'getAccountOwners',
      'getAiConnections',
      'getBudgetActivity',
      'getBudgetOverview',
      'getCategory',
      'getCurrencyCatalog',
      'getCustomServiceProvider',
      'getFeedbackAvailability',
      'getHistoricalRatePolicy',
      'getHousehold',
      'getImportDraft',
      'getImportSession',
      'getMcpAuthorizationRequest',
      'getOperatorAccess',
      'getOperatorAccountAccess',
      'getOperatorSpacePro',
      'getOperatorStatistics',
      'getOverview',
      'getOverviewPeriod',
      'getPeriodReport',
      'getPreferences',
      'getPropertyOwners',
      'getReportAnalysis',
      'getReportOperations',
      'getReportTagExpenses',
      'getService',
      'getSession',
      'getSpace',
      'getSpaceBilling',
      'getSpaceDisplayPreferences',
      'getSpaceSharing',
      'getTag',
      'getValuation',
      'getWallet',
      'getWalletOwners',
      'getWalletReference',
      'identityBackchannelLogout',
      'importCryptoTransaction',
      'inviteSpaceMember',
      'issuePersonalAccessToken',
      'listAccountPlugins',
      'listAccounts',
      'listAssets',
      'listBankAccounts',
      'listBankConnections',
      'listBankHistory',
      'listBankInstitutions',
      'listBankProviderCredentials',
      'listBankReview',
      'listBudgets',
      'listCategories',
      'listCryptoConnections',
      'listCryptoTransactions',
      'listDebts',
      'listEntryChoices',
      'listImportCandidates',
      'listImportDrafts',
      'listImportProposals',
      'listJournal',
      'listJournalHistory',
      'listMySpaceInvitations',
      'listOperatorPluginPolicies',
      'listPayerSubscriptions',
      'listPersonalAccessTokens',
      'listPriceObservations',
      'listPropertyObjects',
      'listPropertyValuations',
      'listSchedules',
      'listServerIntegrations',
      'listServiceProviders',
      'listServices',
      'listSpaces',
      'listTags',
      'listTransactions',
      'listTransfers',
      'listWalletReferences',
      'listWallets',
      'logIn',
      'logInToDemo',
      'logOut',
      'lookupCryptoTransactionSender',
      'mapLegacySpaceBilling',
      'openPayerSubscriptionPortal',
      'openSpaceSubscriptionPortal',
      'openSubscriptionPortal',
      'previewAccountOpening',
      'previewCryptoTransactionImport',
      'previewFeeTransfer',
      'previewImportPromotion',
      'previewItemizedTransaction',
      'previewJournalCorrection',
      'previewJournalCorrectionBatch',
      'previewTransaction',
      'previewTransfer',
      'readBankHistory',
      'readCryptoPortfolio',
      'readCryptoPriceHistory',
      'readCryptoReview',
      'readCryptoReviewSettings',
      'reauthenticate',
      'receiveBillingWebhook',
      'refreshAccountBilling',
      'refreshBankBalances',
      'refreshOperatorStatistics',
      'refreshPayerSubscription',
      'refreshSpaceBilling',
      'resendSpaceInvitation',
      'resolveSchedule',
      'reviseImportDecision',
      'reviseImportDecisions',
      'revokeAiClient',
      'revokeBankProviderCredential',
      'revokeCryptoConnection',
      'revokePersonalAccessToken',
      'revokeSpaceInvitation',
      'revokeSpaceMember',
      'searchOperatorUsers',
      'sendFeedback',
      'setAccountArchived',
      'setAccountOrganization',
      'setAccountOwners',
      'setAccountPlugin',
      'setAccountWallet',
      'setAssetPresentation',
      'setAssetRate',
      'setBankAccountSettings',
      'setBudget',
      'setCategory',
      'setCryptoReviewSettings',
      'setCustomServiceProvider',
      'setDebt',
      'setHistoricalRatePolicy',
      'setOperatorAccountPluginGrant',
      'setOperatorAccountPro',
      'setOperatorPluginPolicy',
      'setOperatorSpacePro',
      'setPerson',
      'setPropertyOwners',
      'setPropertyValuation',
      'setSchedule',
      'setServerIntegration',
      'setService',
      'setTag',
      'setTransactionField',
      'setWallet',
      'setWalletOwners',
      'setWalletReference',
      'startBankAuthorization',
      'startIdentitySignIn',
      'startSpaceSubscriptionCheckout',
      'startSubscriptionCheckout',
      'syncCryptoConnection',
      'transferSpaceOwnership',
      'updatePreferences',
      'updateSpaceDisplayPreferences',
      'updateSpaceSettings',
      'verifyImportResults',
    ]);
  });

  it('gives every operation a stable identifier', () => {
    for (const { path, method, operation } of operations()) {
      expect(`${method} ${path}: ${operation.operationId ?? ''}`).toMatch(/: [a-z][A-Za-z]+$/);
    }
  });

  it('declares every operation tag in the root catalog', () => {
    const declared = new Set((document.tags ?? []).map((tag) => tag.name));
    for (const { operation } of operations()) {
      const tags = (operation as Operation & { readonly tags?: readonly string[] }).tags ?? [];
      for (const tag of tags) {
        expect(declared.has(tag)).toBe(true);
      }
    }
  });

  it('declares the dual session-or-PAT boundary and getSpace scope', () => {
    expect(document.components?.securitySchemes).toMatchObject({
      sessionCookie: { type: 'apiKey', in: 'cookie', name: '__Host-valtally_session' },
      personalAccessToken: { type: 'http', scheme: 'bearer' },
    });
    const getSpace = operations().find(
      ({ operation }) => operation.operationId === 'getSpace',
    )?.operation;
    expect(getSpace?.security).toEqual([{ sessionCookie: [] }, { personalAccessToken: [] }]);
    expect(getSpace?.description).toContain('space:read');
  });

  it('declares credential and account lifecycle operations as session-only', () => {
    for (const operationId of [
      'deleteCurrentAccount',
      'getAccountDeletionAvailability',
      'transferSpaceOwnership',
      'getOperatorStatistics',
      'refreshOperatorStatistics',
      'reauthenticate',
      'listPersonalAccessTokens',
      'issuePersonalAccessToken',
      'revokeBankProviderCredential',
      'revokePersonalAccessToken',
    ]) {
      expect(operationNamed(operationId).security, operationId).toEqual([{ sessionCookie: [] }]);
    }
  });

  it('declares the exact account session-or-PAT scope boundary', () => {
    for (const operationId of [
      'listAccounts',
      'getAccount',
      'createAccount',
      'getAccountBalance',
      'getAccountBalances',
      'listPropertyObjects',
      'listPropertyValuations',
      'getPropertyOwners',
      'createPropertyObject',
      'setPropertyOwners',
      'setPropertyValuation',
      'previewAccountOpening',
      'previewFeeTransfer',
      'previewImportPromotion',
      'previewJournalCorrection',
      'commitAccountOpening',
      'commitFeeTransfer',
      'commitImportPromotion',
      'commitJournalCorrection',
    ]) {
      expect(operationNamed(operationId).security, operationId).toEqual([
        { sessionCookie: [] },
        { personalAccessToken: [] },
      ]);
    }
    expect(operationNamed('listAccounts').description).toContain('accounts:read');
    expect(operationNamed('getAccount').description).toContain('accounts:read');
    expect(operationNamed('createAccount').description).toContain('accounts:write');
    expect(operationNamed('createAccount').description).toContain('configuration:write');
    expect(operationNamed('getAccountBalance').description).toContain('transactions:read');
    for (const operationId of ['previewAccountOpening', 'commitAccountOpening']) {
      expect(operationNamed(operationId).description).toContain('transactions:read');
      expect(operationNamed(operationId).description).toContain('transactions:write');
    }
  });

  it('publishes the bounded exact opening command, receipt, result, and idempotency contract', () => {
    const command = document.components?.schemas?.['AccountOpeningCommand'];
    const quantity = command?.properties?.['amount']?.properties?.['quantity'];
    const preview = document.components?.schemas?.['AccountOpeningPreview'];
    const receipt = preview?.properties?.['receipt']?.anyOf?.[0];
    const commit = operationNamed('commitAccountOpening');
    const routeByOperation: Record<string, string> = Object.fromEntries(
      operations().map(({ path, method, operation }): readonly [string, string] => [
        operation.operationId ?? '',
        `${method} ${path}`,
      ]),
    );

    expect(routeByOperation).toMatchObject({
      getAccountBalance: 'get /api/v1/spaces/{space_id}/accounts/{account_id}/balance',
      previewAccountOpening: 'post /api/v1/spaces/{space_id}/accounts/{account_id}/opening/preview',
      commitAccountOpening: 'post /api/v1/spaces/{space_id}/accounts/{account_id}/opening/commit',
    });
    expect(quantity).toMatchObject({
      pattern: OPENING_QUANTITY_PATTERN,
      maxLength: OPENING_QUANTITY_MAX_LENGTH,
    });
    expect(receipt).toMatchObject({
      pattern: OPENING_RECEIPT_PATTERN,
      maxLength: OPENING_RECEIPT_MAX_LENGTH,
    });
    expect(preview?.required).toEqual([
      'command',
      'account',
      'ledger_quantity',
      'consequences',
      'projected_balance',
      'commit_required',
      'receipt',
      'receipt_expires_at',
    ]);
    expect(headerNames(commit, 'header')).toContain('idempotency-key');
    expect(client).toContain('export const getAccountBalance =');
    expect(client).toContain('export const previewAccountOpening =');
    expect(client).toContain('export const commitAccountOpening =');
    expect(client).toContain('export interface CommitAccountOpeningResult');
  });

  it('publishes the Access-owned PAT lexical contract exactly', () => {
    const prefix = document.components?.schemas?.['PersonalAccessToken']?.properties?.['prefix'];
    const issue = operationNamed('issuePersonalAccessToken');
    const token =
      issue.responses?.['201']?.content?.['application/json']?.schema?.properties?.['token'];

    expect(prefix).toMatchObject({
      pattern: PAT_PUBLIC_PREFIX_PATTERN,
      minLength: PAT_PUBLIC_PREFIX_LENGTH,
      maxLength: PAT_PUBLIC_PREFIX_LENGTH,
    });
    expect(token).toMatchObject({
      pattern: PAT_CREDENTIAL_PATTERN,
      minLength: PAT_CREDENTIAL_LENGTH,
      maxLength: PAT_CREDENTIAL_LENGTH,
    });
  });

  it('bounds and cursor-paginates PAT metadata in OpenAPI and the generated client', () => {
    const operation = operationNamed('listPersonalAccessTokens');
    const query = (operation.parameters ?? []).filter((parameter) => parameter.in === 'query');
    const response = operation.responses?.['200']?.content?.['application/json']?.schema;

    expect(query.map((parameter) => parameter.name)).toEqual(['cursor', 'limit']);
    expect(query.find((parameter) => parameter.name === 'cursor')?.schema?.pattern).toBe(
      '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$',
    );
    expect(query.find((parameter) => parameter.name === 'limit')?.schema?.pattern).toBe(
      '^([1-9]|[1-9][0-9]|1[0-9]{2}|200)$',
    );
    expect(response?.required).toEqual(['personal_access_tokens', 'next_cursor']);
    expect(response?.properties?.['personal_access_tokens']?.maxItems).toBe(200);
    expect(client).toContain('export type ListPersonalAccessTokensParams = {');
    expect(client).toContain('next_cursor: string | null;');
  });

  it('preserves required Asset accounting fields with optional presentation metadata', () => {
    const asset = document.components?.schemas?.['Asset'];

    expect(asset?.required).toEqual(['id', 'code', 'kind', 'decimal_places', 'display_precision']);
    expect(Object.keys(asset?.properties ?? {})).toEqual([
      'display_name',
      'short_designation',
      'presentation_version',
      'id',
      'code',
      'kind',
      'decimal_places',
      'display_precision',
    ]);
  });

  it('publishes bounded journal pages up to 200 while retaining the separate summary bound', () => {
    const journal = operationNamed('listJournal');
    const limit = journal.parameters?.find((parameter) => parameter.name === 'limit');
    expect(limit?.schema?.pattern).toBe('^([1-9]|[1-9][0-9]|1[0-9]{2}|200)$');
    expect(
      journal.responses?.['200']?.content?.['application/json']?.schema?.properties?.['operations']
        ?.maxItems,
    ).toBe(200);
    expect(
      journal.responses?.['200']?.content?.['application/json']?.schema?.properties?.['summary']
        ?.maxItems,
    ).toBe(50);
  });

  it('publishes the exact bounded account model and UUID cursor page', () => {
    const account = document.components?.schemas?.['Account'];
    const accountAsset = document.components?.schemas?.['AccountAsset'];
    const list = operationNamed('listAccounts');
    const query = (list.parameters ?? []).filter((parameter) => parameter.in === 'query');
    const response = list.responses?.['200']?.content?.['application/json']?.schema;

    expect(account?.properties?.['name']).toMatchObject({ type: 'string', maxLength: 80 });
    expect(account?.properties?.['account_type']?.anyOf?.map((schema) => schema.enum?.[0])).toEqual(
      ['generic', 'cash', 'bank'],
    );
    expect(
      account?.properties?.['accounting_role']?.anyOf?.map((schema) => schema.enum?.[0]),
    ).toEqual(['asset', 'liability']);
    expect(accountAsset?.properties?.['code']).toMatchObject({
      type: 'string',
      pattern: '^[A-Z][A-Z0-9]{2,11}$',
    });
    expect(accountAsset?.properties?.['network']?.anyOf?.[0]).toMatchObject({
      type: 'string',
      pattern: '^[a-z0-9][a-z0-9._-]{0,63}$',
    });
    expect(accountAsset?.properties?.['contract_address']?.anyOf?.[0]).toMatchObject({
      type: 'string',
      pattern: '^[A-Za-z0-9:._-]{1,128}$',
    });
    expect(accountAsset?.properties?.['decimal_places']).toMatchObject({ minimum: 0, maximum: 30 });
    expect(accountAsset?.properties?.['display_precision']).toMatchObject({
      minimum: 0,
      maximum: 30,
    });
    expect(query.map((parameter) => parameter.name)).toEqual([
      'cursor',
      'limit',
      'state',
      'search',
      'account_group',
      'group_name',
      'favorite',
      'order',
    ]);
    expect(list.description).toContain('transactions:read');
    expect(query.find((parameter) => parameter.name === 'order')?.schema?.enum).toEqual(['usage']);
    expect(query.find((parameter) => parameter.name === 'cursor')?.schema?.pattern).toBe(
      '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$',
    );
    expect(query.find((parameter) => parameter.name === 'limit')?.schema?.pattern).toBe(
      '^([1-9]|[1-9][0-9]|1[0-9]{2}|200)$',
    );
    expect(response?.properties?.['accounts']?.maxItems).toBe(200);
    expect(response?.required).toEqual(['accounts', 'next_cursor']);
  });

  it('keeps exact crypto coordinates required on the new account asset component', () => {
    const accountAsset = document.components?.schemas?.['AccountAsset'];

    expect(accountAsset?.required).toContain('network');
    expect(accountAsset?.required).toContain('contract_address');
  });

  it('keeps every path under the versioned prefix', () => {
    for (const path of Object.keys(document.paths ?? {})) {
      expect(path.startsWith('/api/v1/')).toBe(true);
    }
  });

  it('documents what each operation is for', () => {
    for (const { operation } of operations()) {
      expect((operation.summary ?? '').length > 0, operation.operationId).toBe(true);
      expect((operation.description ?? '').length > 0, operation.operationId).toBe(true);
    }
  });

  it('answers every failure with Problem Details', () => {
    for (const { operation } of operations()) {
      for (const [status, response] of Object.entries(operation.responses ?? {})) {
        if (Number(status) < 400) {
          continue;
        }
        expect(Object.keys(response.content ?? {})).toEqual(['application/problem+json']);
      }
    }
  });

  it('names no property that would carry a credential in a response', () => {
    const responses = JSON.stringify(
      operations().map(({ operation }) => operation.responses ?? {}),
    );

    for (const forbidden of ['password', 'password_hash', 'setup_secret', 'token_hash']) {
      expect(responses.includes(forbidden)).toBe(false);
    }
  });

  it('keeps credential-shaped response properties confined to one-time PAT issue', () => {
    const forbidden = new Set([
      'password',
      'password_hash',
      'secret',
      'credential',
      'digest',
      'token_hash',
      'access_token',
    ]);
    for (const { operation } of operations()) {
      for (const [status, response] of Object.entries(operation.responses ?? {})) {
        const schema = response.content?.['application/json']?.schema;
        const names = Object.keys(schema?.properties ?? {});
        const allowedToken =
          operation.operationId === 'issuePersonalAccessToken' && status === '201';
        expect(names.filter((name) => forbidden.has(name))).toEqual([]);
        expect(names.includes('token')).toBe(allowedToken);
      }
    }
  });

  it('is stored as formatted JSON, so a contract change reads as a reviewable diff', () => {
    expect(raw).toBe(`${JSON.stringify(document, null, 2)}\n`);
  });

  it('makes account idempotency and bounded retry part of the typed contract', () => {
    const operation = operationNamed('createAccount');
    const conflictHeaders = operation.responses?.['409']?.headers ?? {};

    expect(headerNames(operation, 'header')).toContain('idempotency-key');
    expect(Object.keys(conflictHeaders).map((name) => name.toLowerCase())).toContain('retry-after');
    expect(client).toContain("'idempotency-key': string;");
    expect(client).toContain('export interface CreateAccountResult');
  });

  it.each(CONDITIONAL_OPERATIONS)('declares the precondition %s requires', (operationId) => {
    const operation = operationNamed(operationId);

    // Documented as a header the caller sends. A caller that cannot see it in the
    // contract would have to discover the 428 by being refused.
    expect(headerNames(operation, 'header')).toContain('if-match');
  });

  it.each(CONDITIONAL_OPERATIONS)('answers %s without a precondition with 428', (operationId) => {
    expect(Object.keys(operationNamed(operationId).responses ?? {})).toContain('428');
  });

  it.each(CONDITIONAL_OPERATIONS)('answers %s against a stale precondition with 412', (id) => {
    expect(Object.keys(operationNamed(id).responses ?? {})).toContain('412');
  });

  it.each(TAG_ISSUING_OPERATIONS)('documents the entity tag %s answers with', (operationId) => {
    const operation = operationNamed(operationId);
    const success = Object.entries(operation.responses ?? {}).find(
      ([status]) => Number(status) < 300,
    );
    const headers = Object.keys(success?.[1].headers ?? {}).map((name) => name.toLowerCase());

    expect(headers).toContain('etag');
  });
});

describe('the generated client', () => {
  it('types account listing and the reset generic liability model', () => {
    expect(client).toContain('export type ListAccountsParams = {');
    expect(client).toContain('export const AccountAccountType =');
    expect(client).toContain("'generic'");
    expect(client).toContain("'liability'");
    expect(client).toContain('export const listAccounts =');
  });

  it.each(CONDITIONAL_OPERATIONS)('types the precondition %s requires', (operationId) => {
    // The precondition is an argument of the operation the browser calls, not something
    // a caller remembers to smuggle through the request-options escape hatch beside it.
    const headers = `${operationId[0]?.toUpperCase() ?? ''}${operationId.slice(1)}Headers`;

    expect(client).toContain(`export type ${headers} = {`);
    expect(client).toContain(`headers?: ${headers},`);
    expect(client.slice(client.indexOf(`export type ${headers} = {`))).toMatch(
      /^export type \w+Headers = \{[^}]*'if-match'\?: string;/,
    );
  });
});

it('publishes versioned service and wallet configuration without weakening existing account identity', async () => {
  const document = JSON.parse(await readFile(DOCUMENT, 'utf8')) as {
    paths: Record<string, unknown>;
  };
  for (const path of ['services', 'wallets', 'wallet-references']) {
    expect(document.paths).toHaveProperty(
      `/api/v1/spaces/{space_id}/${path}/{resource_id}/configuration`,
    );
  }
});

it('exposes a searchable service catalog and space-owned custom provider configuration', async () => {
  const api = JSON.parse(await readFile(DOCUMENT, 'utf8')) as { paths: Record<string, unknown> };
  expect(api.paths).toHaveProperty('/api/v1/spaces/{space_id}/service-providers');
  expect(api.paths).toHaveProperty(
    '/api/v1/spaces/{space_id}/service-providers/{resource_id}/configuration',
  );
});

it('keeps category appearance out of tag schemas and generated tag bodies', () => {
  for (const [get, set, allowed] of [
    ['getCategory', 'setCategory', true],
    ['getTag', 'setTag', false],
  ] as const) {
    const read = operationNamed(get).responses?.['200']?.content?.['application/json']?.schema;
    const write = operationNamed(set).requestBody?.content?.['application/json']?.schema;
    for (const key of ['icon', 'color', 'sort_order']) {
      expect(Object.hasOwn(read?.properties ?? {}, key)).toBe(allowed);
      expect(Object.hasOwn(write?.properties ?? {}, key)).toBe(allowed);
    }
  }
  const tagBody = client.split('export type SetTagBody = {')[1]!.split('};')[0]!;
  expect(tagBody).not.toMatch(/icon|color|sort_order/);
});

it('exposes the same additive column filters for journal reads and exports', () => {
  for (const operation of ['listJournal', 'exportJournal']) {
    const parameters = operationNamed(operation).parameters ?? [];
    for (const name of ['merchant', 'comment', 'participant_id', 'amount_min', 'amount_max'])
      expect(
        parameters.some((parameter) => parameter.name === name && parameter.in === 'query'),
      ).toBe(true);
  }
});
