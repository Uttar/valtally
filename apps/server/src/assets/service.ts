// tenancy-family: foundation
import type { Transaction } from 'kysely';

import type { DatabaseSchema } from '../database.js';
import { currencyDecimalPlaces, isKnownCurrency } from './precision.js';

/**
 * The Assets & Valuation application interface.
 *
 * It is the only writer of `assets`. Another module that needs an asset asks for one
 * through here and passes its own unit of work, so asset and domain consumer can commit
 * together without either module writing the other's table.
 */

export type AssetKind = 'fiat' | 'crypto';

export interface AssetIdentity {
  readonly displayName?: string | null;
  readonly shortDesignation?: string | null;
  readonly presentationVersion?: number;
  readonly id: string;
  readonly code: string;
  readonly kind: AssetKind;
  readonly decimalPlaces: number;
  readonly displayPrecision: number;
  readonly network: string | null;
  readonly contractAddress: string | null;
}

export interface AssetDefinition {
  readonly code: string;
  readonly kind: AssetKind;
  readonly decimalPlaces: number;
  readonly displayPrecision: number;
  readonly network: string | null;
  readonly contractAddress: string | null;
}

export type AssetDefinitionField =
  'code' | 'kind' | 'decimal_places' | 'display_precision' | 'network' | 'contract_address';

export interface CreateFiatAssetCommand {
  readonly financialSpaceId: string;
  readonly code: string;
}

export type CreateAssetOutcome =
  | { readonly ok: true; readonly asset: AssetIdentity }
  | { readonly ok: false; readonly failure: 'unknown_currency' };

export type ResolveAssetOutcome =
  | { readonly ok: true; readonly asset: AssetIdentity }
  | {
      readonly ok: false;
      readonly failure: {
        readonly kind: 'validation_failed';
        readonly fields: AssetDefinitionField[];
      };
    };

export type InspectAssetDefinitionsOutcome =
  | { readonly ok: true; readonly existing: readonly AssetIdentity[] }
  | Extract<ResolveAssetOutcome, { readonly ok: false }>;

export interface AssetsService {
  /** Creates the base fiat identity during the space's own unit of work. */
  createFiatAsset(
    trx: Transaction<DatabaseSchema>,
    command: CreateFiatAssetCommand,
  ): Promise<CreateAssetOutcome>;

  /**
   * Resolves an exact definition by code or creates it in the caller's unit of work.
   * Reusing a code for different identity metadata is a field-safe rejection.
   */
  resolveAssetDefinition(
    trx: Transaction<DatabaseSchema>,
    command: { readonly financialSpaceId: string; readonly definition: AssetDefinition },
  ): Promise<ResolveAssetOutcome>;

  /** Read-only exact identity checks, including consistency within one proposed set. */
  inspectAssetDefinitions(
    trx: Transaction<DatabaseSchema>,
    command: {
      readonly financialSpaceId: string;
      readonly definitions: readonly AssetDefinition[];
    },
  ): Promise<InspectAssetDefinitionsOutcome>;

  readAssets(
    trx: Transaction<DatabaseSchema>,
    financialSpaceId: string,
    ids: readonly string[],
  ): Promise<ReadonlyMap<string, AssetIdentity>>;

  readAsset(
    trx: Transaction<DatabaseSchema>,
    reference: { readonly financialSpaceId: string; readonly id: string },
  ): Promise<AssetIdentity | undefined>;
}

interface AssetRow {
  readonly display_name: string | null;
  readonly short_designation: string | null;
  readonly presentation_version: number;
  readonly id: string;
  readonly code: string;
  readonly kind: AssetKind;
  readonly decimal_places: number;
  readonly display_precision: number;
  readonly network: string | null;
  readonly contract_address: string | null;
}

export const ASSET_COLUMNS = [
  'display_name',
  'short_designation',
  'presentation_version',
  'id',
  'code',
  'kind',
  'decimal_places',
  'display_precision',
  'network',
  'contract_address',
] as const;

export function assetIdentity(row: AssetRow): AssetIdentity {
  return {
    displayName: row.display_name,
    shortDesignation: row.short_designation,
    presentationVersion: row.presentation_version,
    id: row.id,
    code: row.code,
    kind: row.kind,
    decimalPlaces: row.decimal_places,
    displayPrecision: row.display_precision,
    network: row.network,
    contractAddress: row.contract_address,
  };
}

function validatePrecision(definition: AssetDefinition): AssetDefinitionField[] {
  const invalid: AssetDefinitionField[] = [];
  if (
    !Number.isInteger(definition.decimalPlaces) ||
    definition.decimalPlaces < 0 ||
    definition.decimalPlaces > 30
  ) {
    invalid.push('decimal_places');
  }
  if (
    !Number.isInteger(definition.displayPrecision) ||
    definition.displayPrecision < 0 ||
    definition.displayPrecision > definition.decimalPlaces
  ) {
    invalid.push('display_precision');
  }
  return invalid;
}

function validateCoordinates(definition: AssetDefinition): AssetDefinitionField[] {
  const invalid: AssetDefinitionField[] = [];
  if (definition.network !== null && !/^[a-z0-9][a-z0-9._-]{0,63}$/.test(definition.network)) {
    invalid.push('network');
  }
  if (
    definition.contractAddress !== null &&
    !/^[A-Za-z0-9:._-]{1,128}$/.test(definition.contractAddress)
  ) {
    invalid.push('contract_address');
  }
  if (definition.kind === 'fiat') {
    if (definition.network !== null) invalid.push('network');
    if (definition.contractAddress !== null) invalid.push('contract_address');
  } else if (definition.contractAddress !== null && definition.network === null) {
    invalid.push('network');
  }
  return invalid;
}

export function validateDefinition(definition: AssetDefinition): AssetDefinitionField[] {
  const invalid: AssetDefinitionField[] = [
    ...validatePrecision(definition),
    ...validateCoordinates(definition),
  ];
  if (!/^[A-Z][A-Z0-9]{2,11}$/.test(definition.code)) {
    invalid.push('code');
  }
  return [...new Set(invalid)];
}

function mismatchedFields(
  row: AssetDefinition,
  definition: AssetDefinition,
): AssetDefinitionField[] {
  const fields: AssetDefinitionField[] = [];
  if (row.kind !== definition.kind) fields.push('kind');
  if (row.decimalPlaces !== definition.decimalPlaces) fields.push('decimal_places');
  if (row.displayPrecision !== definition.displayPrecision) fields.push('display_precision');
  if (row.network !== definition.network) fields.push('network');
  if (row.contractAddress !== definition.contractAddress) fields.push('contract_address');
  return fields;
}

export function createAssetsService(): AssetsService {
  return {
    async createFiatAsset(trx, command) {
      const code = command.code.trim().toUpperCase();
      if (!isKnownCurrency(code)) {
        return { ok: false, failure: 'unknown_currency' };
      }
      const places = currencyDecimalPlaces(code);
      const created = await trx
        .insertInto('assets')
        .values({
          financial_space_id: command.financialSpaceId,
          code,
          kind: 'fiat',
          decimal_places: places,
          // Display never shows more digits than the asset holds. A person who wants
          // fewer changes it; nothing here guesses on their behalf.
          display_precision: places,
          network: null,
          contract_address: null,
        })
        .returning(ASSET_COLUMNS)
        .executeTakeFirstOrThrow();

      return { ok: true, asset: assetIdentity(created) };
    },

    async resolveAssetDefinition(trx, command) {
      const invalid = validateDefinition(command.definition);
      if (invalid.length > 0) {
        return { ok: false, failure: { kind: 'validation_failed', fields: invalid } };
      }

      const created = await trx
        .insertInto('assets')
        .values({
          financial_space_id: command.financialSpaceId,
          code: command.definition.code,
          kind: command.definition.kind,
          decimal_places: command.definition.decimalPlaces,
          display_precision: command.definition.displayPrecision,
          network: command.definition.network,
          contract_address: command.definition.contractAddress,
        })
        .onConflict((conflict) => conflict.columns(['financial_space_id', 'code']).doNothing())
        .returning(ASSET_COLUMNS)
        .executeTakeFirst();
      if (created !== undefined) {
        return { ok: true, asset: assetIdentity(created) };
      }

      const existing = await trx
        .selectFrom('assets')
        .select(ASSET_COLUMNS)
        .where('financial_space_id', '=', command.financialSpaceId)
        .where('code', '=', command.definition.code)
        .executeTakeFirstOrThrow();
      const mismatched = mismatchedFields(assetIdentity(existing), command.definition);
      return mismatched.length === 0
        ? { ok: true, asset: assetIdentity(existing) }
        : {
            ok: false,
            failure: { kind: 'validation_failed', fields: mismatched },
          };
    },

    async inspectAssetDefinitions(trx, command) {
      const definitions = new Map<string, AssetDefinition>();
      for (const definition of command.definitions) {
        const prior = definitions.get(definition.code);
        const fields = [
          ...validateDefinition(definition),
          ...(prior === undefined ? [] : mismatchedFields(prior, definition)),
        ];
        if (fields.length > 0)
          return {
            ok: false,
            failure: { kind: 'validation_failed', fields: [...new Set(fields)] },
          };
        definitions.set(definition.code, definition);
      }
      if (definitions.size === 0) return { ok: true, existing: [] };
      const rows = await trx
        .selectFrom('assets')
        .select(ASSET_COLUMNS)
        .where('financial_space_id', '=', command.financialSpaceId)
        .where('code', 'in', [...definitions.keys()])
        .execute();
      for (const row of rows) {
        const fields = mismatchedFields(assetIdentity(row), definitions.get(row.code)!);
        if (fields.length > 0) return { ok: false, failure: { kind: 'validation_failed', fields } };
      }
      return { ok: true, existing: rows.map(assetIdentity) };
    },

    async readAssets(trx, financialSpaceId, ids) {
      const unique = [...new Set(ids)];
      const result = new Map<string, AssetIdentity>();
      for (let offset = 0; offset < unique.length; offset += 200) {
        const rows = await trx
          .selectFrom('assets')
          .select(ASSET_COLUMNS)
          .where('financial_space_id', '=', financialSpaceId)
          .where('id', 'in', unique.slice(offset, offset + 200))
          .execute();
        for (const row of rows) result.set(row.id, assetIdentity(row));
      }
      return result;
    },

    async readAsset(trx, reference) {
      const asset = await trx
        .selectFrom('assets')
        .select(ASSET_COLUMNS)
        .where('financial_space_id', '=', reference.financialSpaceId)
        .where('id', '=', reference.id)
        .executeTakeFirst();

      return asset === undefined ? undefined : assetIdentity(asset);
    },
  };
}
