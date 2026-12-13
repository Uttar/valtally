import { delegation } from './delegation.js';
// tenancy-family: foundation
import { sql, type Kysely } from 'kysely';

import type { DatabaseSchema } from '../database.js';
import { requireUiLocale, type UiLocale } from '../locales.js';

/**
 * The owner's interface preference.
 *
 * Actor-scoped, like `users` and `sessions`: a preference belongs to one person and to
 * no financial space, so it carries no tenancy column and is protected by least-privilege
 * grants rather than by a policy with nothing to compare against. An absent row means no
 * stated preference, which is what lets the device and then the browser decide.
 */

/**
 * Version zero is the state before anything has ever been stated. From the first write
 * onwards a row exists and its version only ever advances, including when the locale is
 * cleared, so an entity tag issued once can never become valid a second time.
 */
export const NO_PREFERENCE_VERSION = 0;

export interface OptionalFeatures {
  readonly fx_fees: boolean;
  readonly historical_rates: boolean;
  readonly category_appearance: boolean;
  readonly quick_undo: boolean;
  readonly journal_url_state: boolean;
}

export interface AccountAppearance {
  readonly mode: 'system' | 'light' | 'dark';
  readonly theme: 'leaf' | 'indigo';
  readonly layout: 'journal' | 'summary-first';
}

export interface ReportPreset {
  readonly id: string;
  readonly space_id: string;
  readonly name: string;
  readonly period:
    'month' | 'lastMonth' | 'quarter' | 'year' | 'lastYear' | 'last12' | 'all' | 'custom';
  readonly asset_id?: string;
  readonly settings?: {
    readonly mode: 'expense' | 'income' | 'cashflow';
    readonly chart: 'breakdown' | 'trend' | 'tags';
    readonly presentation: 'chart' | 'table' | 'matrix';
    readonly interval: 'day' | 'week' | 'month' | 'quarter' | 'year';
    readonly sort: 'largest' | 'smallest' | 'name';
    readonly search: string;
    readonly comparison: 'off' | 'previous' | 'year' | 'custom';
    readonly elapsed: boolean;
    readonly show_all_categories?: boolean;
    readonly compare_from?: string;
    readonly compare_to?: string;
  };
  readonly filters: {
    readonly account_ids?: string;
    readonly exclude_account_ids?: string;
    readonly category_ids?: string;
    readonly exclude_category_ids?: string;
    readonly tag_ids?: string;
    readonly exclude_tag_ids?: string;
    readonly account_id?: string;
    readonly category_id?: string;
    readonly tag_id?: string;
    readonly person_id?: string;
    readonly field_id?: string;
    readonly option_id?: string;
    readonly from?: string;
    readonly to?: string;
  };
}
type PresentationOptions = Partial<OptionalFeatures> & {
  readonly budget_baseline?: 'even' | 'payments' | null;
};
export interface Preferences extends PresentationOptions {
  readonly appearance?: AccountAppearance | null;
  readonly reportPresets?: readonly ReportPreset[];
  readonly uiLocale: UiLocale | null;
  readonly transactionItemization?: boolean;
  readonly version: number;
}

export type WritePreferencesOutcome =
  | { readonly ok: true; readonly preferences: Preferences }
  | { readonly ok: false; readonly failure: 'precondition_failed' };

export interface PreferencesService {
  read(userId: string): Promise<Preferences>;
  /**
   * States or clears the preference, but only if `expectedVersion` is still the current
   * one. The comparison is part of the writing statement, so two callers holding the same
   * version cannot both succeed.
   */
  write(
    userId: string,
    uiLocale: UiLocale | null,
    expectedVersion: number,
    transactionItemization?: boolean,
    features?: PresentationOptions,
    reportPresets?: readonly ReportPreset[],
    appearance?: AccountAppearance | null,
  ): Promise<WritePreferencesOutcome>;
}

const NONE: Preferences = {
  appearance: null,
  uiLocale: null,
  reportPresets: [],
  transactionItemization: false,
  version: NO_PREFERENCE_VERSION,
  fx_fees: false,
  historical_rates: false,
  category_appearance: false,
  quick_undo: false,
  journal_url_state: false,
};
const STALE = { ok: false, failure: 'precondition_failed' } as const;

export function createPreferencesService(db: Kysely<DatabaseSchema>): PreferencesService {
  return {
    async read(userId) {
      const executor = delegation()?.trx ?? db;
      const stored = await executor
        .selectFrom('user_preferences')
        .select([
          'appearance',
          'budget_baseline',
          'ui_locale',
          'report_presets',
          'version',
          'transaction_itemization',
          'quick_undo',
          'journal_url_state',
          'category_appearance',
          'historical_rates',
          'fx_fees',
        ])
        .where('user_id', '=', userId)
        .executeTakeFirst();
      if (stored === undefined) {
        return NONE;
      }
      return {
        appearance: stored.appearance,
        budget_baseline: stored.budget_baseline,
        uiLocale: stored.ui_locale === null ? null : requireUiLocale(stored.ui_locale),
        version: stored.version,
        reportPresets: stored.report_presets,
        transactionItemization: stored.transaction_itemization,
        fx_fees: stored.fx_fees,
        historical_rates: stored.historical_rates,
        category_appearance: stored.category_appearance,
        quick_undo: stored.quick_undo,
        journal_url_state: stored.journal_url_state,
      };
    },

    async write(
      userId,
      uiLocale,
      expectedVersion,
      transactionItemization,
      features = {},
      reportPresets,
      appearance,
    ) {
      const executor = delegation()?.trx ?? db;
      // Stating and clearing are the same write. Only the first one creates the row, and
      // nothing ever removes it, so the version is monotonic for the life of the account.
      if (expectedVersion === NO_PREFERENCE_VERSION) {
        const inserted = await executor
          .insertInto('user_preferences')
          .values({
            appearance: appearance == null ? null : JSON.stringify(appearance),
            user_id: userId,
            report_presets: JSON.stringify(reportPresets ?? []),
            ui_locale: uiLocale,
            transaction_itemization: transactionItemization ?? false,
            ...features,
          })
          .onConflict((conflict) => conflict.column('user_id').doNothing())
          .executeTakeFirst();
        return Number(inserted.numInsertedOrUpdatedRows ?? 0) === 1
          ? {
              ok: true,
              preferences: {
                appearance: appearance ?? null,
                budget_baseline: features.budget_baseline ?? null,
                uiLocale,
                reportPresets: reportPresets ?? [],
                transactionItemization: transactionItemization ?? false,
                fx_fees: features.fx_fees ?? false,
                historical_rates: features.historical_rates ?? false,
                category_appearance: features.category_appearance ?? false,
                quick_undo: features.quick_undo ?? false,
                journal_url_state: features.journal_url_state ?? false,
                version: 1,
              },
            }
          : STALE;
      }

      const updated = await executor
        .updateTable('user_preferences')
        .set({
          ...(appearance === undefined
            ? {}
            : { appearance: appearance === null ? null : JSON.stringify(appearance) }),
          ui_locale: uiLocale,
          ...(reportPresets === undefined ? {} : { report_presets: JSON.stringify(reportPresets) }),
          ...(transactionItemization === undefined
            ? {}
            : { transaction_itemization: transactionItemization }),
          ...features,
          updated_at: new Date(),
          version: sql<number>`${sql.ref('version')} + 1`,
        })
        .where('user_id', '=', userId)
        .where('version', '=', expectedVersion)
        .returning([
          'appearance',
          'budget_baseline',
          'version',
          'report_presets',
          'transaction_itemization',
          'quick_undo',
          'journal_url_state',
          'category_appearance',
          'historical_rates',
          'fx_fees',
        ])
        .executeTakeFirst();
      return updated === undefined
        ? STALE
        : {
            ok: true,
            preferences: {
              appearance: updated.appearance,
              budget_baseline: updated.budget_baseline,
              uiLocale,
              reportPresets: updated.report_presets,
              transactionItemization: updated.transaction_itemization,
              fx_fees: updated.fx_fees,
              historical_rates: updated.historical_rates,
              category_appearance: updated.category_appearance,
              quick_undo: updated.quick_undo,
              journal_url_state: updated.journal_url_state,
              version: updated.version,
            },
          };
    },
  };
}
