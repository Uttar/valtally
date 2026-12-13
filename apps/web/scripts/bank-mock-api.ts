/** Synthetic UI contract simulator. Never imported by production code. */
import type {
  GetSpaceDisplayPreferences200,
  UpdateSpaceDisplayPreferencesBody,
} from '../src/api/generated/valtally.js';

export const mockId = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const asset = {
  id: mockId(2),
  code: 'EUR',
  kind: 'fiat',
  decimal_places: 2,
  display_precision: 2,
  network: null,
  contract_address: null,
};
const space = {
  id: mockId(1),
  name: 'Synthetic banking workspace',
  timezone: 'UTC',
  default_locale: 'en',
  base_asset: asset,
  version: 1,
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
};
export const scenarios = [
  'normal',
  'empty',
  'fetch-error',
  'expired',
  'unconnected',
  'limited',
  'no-matching-account',
] as const;
export type Scenario = (typeof scenarios)[number];
type Row = {
  id: string;
  amount: string;
  currency: string;
  direction: 'expense' | 'income';
  status: string;
  date: string | null;
  description: string;
  fallback_identity: boolean;
  overlap: boolean;
  decision: string;
};
type Run = {
  id: string;
  account_link_id: string;
  state: string;
  page: number;
  row_count: number;
  date_from: string | null;
  earliest_date: string | null;
  latest_date: string | null;
  account_id: string | null;
  has_opening: boolean;
};
export function createBankMock(scenario: Scenario = 'normal') {
  let display: GetSpaceDisplayPreferences200 = { version: 0 };
  const runs = new Map<string, Run>();
  const decisions = new Map<string, string>();
  const keys = new Map<string, unknown>();
  const applyCommands = new Map<string, string>();
  const links = new Map<string, { journal_entry_id: string; revision_id: string }>();
  let mappedAccount: string | null = null,
    interval: number | null = 24,
    settingsVersion = 1;
  let version = 0,
    failed = false,
    connected = scenario !== 'unconnected',
    balances = false;
  const rows: Row[] = Array.from({ length: scenario === 'empty' ? 0 : 61 }, (_, i) => ({
    id: mockId(100 + i),
    amount: i === 0 ? '0' : i === 3 ? '9007199254740993.12' : i === 5 ? '2100' : '12.34',
    currency: 'EUR',
    direction: i === 5 ? 'income' : 'expense',
    status: i === 1 ? 'PDNG' : 'BOOK',
    date:
      i === 1
        ? null
        : i === 6 || i === 7
          ? '2026-09-14'
          : `2026-09-${String(20 - (i % 20)).padStart(2, '0')}`,
    description:
      i === 0
        ? 'Synthetic zero-value verification'
        : i === 1
          ? 'Synthetic pending card authorization'
          : i === 5
            ? 'Synthetic salary'
            : i === 4
              ? 'Synthetic transfer to savings'
              : i === 6 || i === 7
                ? 'Synthetic identical purchase'
                : `Synthetic purchase ${i + 1}`,
    fallback_identity: i === 6 || i === 7,
    overlap: i === 2,
    decision: 'unreviewed',
  }));
  const matches = (row: Row) =>
    row.overlap
      ? [
          {
            journal_entry_id: mockId(2000),
            revision_id: mockId(2001),
            kind: 'expense',
            comment: 'Synthetic matching manual transaction',
          },
        ]
      : [];
  const account = (id: number, name: string) => ({
    id: mockId(id),
    name,
    account_type: 'bank',
    accounting_role: 'asset',
    normal_balance: 'debit',
    posting_sign_convention: 'debit_positive',
    asset_policy: {
      kind: 'single_asset',
      asset: scenario === 'no-matching-account' ? { ...asset, id: mockId(20), code: 'USD' } : asset,
    },
    version: 1,
    archived_at: null,
  });
  const problem = (status: number, code: string) => ({
    status,
    body: { type: 'about:blank', title: code, status, code, correlation_id: mockId(999) },
  });
  return {
    inspect: () => ({ runs: runs.size, decisions: decisions.size, version }),
    request(
      method: string,
      url: URL,
      body: Record<string, unknown> = {},
      key = '',
    ): { status: number; body: unknown } {
      const path = url.pathname;
      const ok = (value: unknown, status = 200) => ({ status, body: value });
      if (path === '/api/v1/auth/session')
        return ok({
          authenticated: true,
          setup_required: false,
          csrf_token: 'synthetic-csrf',
          user: { id: mockId(3), username: 'synthetic-owner' },
        });
      if (path === '/api/v1/auth/reauthenticate') {
        if (body['password'] !== 'demo') return problem(401, 'invalid_credentials');
        return ok({}, 204);
      }
      if (path === '/api/v1/plugins')
        return ok({
          plugins: [
            { id: 'enable-banking', source: 'bundled', available: true, enabled: true, version: 1 },
            {
              id: 'valtally-property',
              source: 'bundled',
              available: true,
              enabled: true,
              version: 1,
              preference_version: 0,
            },
          ],
        });
      if (path === '/api/v1/preferences') return ok({ ui_locale: null });
      if (path === '/api/v1/spaces') return ok({ spaces: [space], next_cursor: null });
      if (path === `/api/v1/spaces/${space.id}`) return ok(space);
      const prefix = `/api/v1/spaces/${space.id}/`;
      if (!path.startsWith(prefix)) return problem(404, 'not_found');
      const route = path.slice(prefix.length);
      if (route === 'display-preferences') {
        if (method === 'GET') return ok(display);
        if (method !== 'PATCH') return problem(405, 'method_not_allowed');
        const patch = body as UpdateSpaceDisplayPreferencesBody;
        if (patch.expected_version !== display.version) return problem(412, 'precondition_failed');
        display = {
          ...display,
          version: display.version + 1,
          ...(patch.journal && { journal: { ...display.journal, ...patch.journal } }),
          ...(patch.account_groups && {
            account_groups: { ...display.account_groups, ...patch.account_groups },
          }),
        };
        return ok(display);
      }
      if (route === 'bank-provider-credentials')
        return method === 'GET'
          ? ok({
              items: [
                {
                  id: mockId(4),
                  name: 'Synthetic Enable Banking',
                  provider: 'enable_banking',
                  ownership: 'byo',
                },
              ],
              next_cursor: null,
            })
          : problem(400, 'bank_configuration_invalid');
      if (route === 'bank-institutions')
        return ok({
          banks: [{ name: 'Synthetic Bank', country: 'FI', maximum_consent_validity: 86400 }],
        });
      if (route === 'bank-authorizations') {
        return ok({ url: '/bank-connections/callback?code=synthetic&state=synthetic' });
      }
      if (route === 'bank-authorizations/complete') {
        connected = true;
        return ok({ connection_id: mockId(5) });
      }
      if (route === 'bank-connections')
        return ok({
          items: connected
            ? [
                {
                  id: mockId(5),
                  credential_id: mockId(4),
                  institution_name: 'Synthetic Bank',
                  institution_country: 'FI',
                  status: scenario === 'expired' ? 'expired' : 'connected',
                  valid_until: '2099-01-01T00:00:00Z',
                  created_at: '2026-09-01T00:00:00Z',
                  balances_observed_at: null,
                },
              ]
            : [],
          next_cursor: null,
        });
      if (route.endsWith('/balances')) {
        balances = true;
        return scenario === 'expired'
          ? problem(409, 'bank_connection_expired')
          : ok({ connection_id: mockId(5) });
      }
      if (route.endsWith('/accounts') && route.startsWith('bank-connections/'))
        return ok({
          accounts: [
            {
              id: mockId(6),
              name: 'Everyday account · Synthetic',
              currency: 'EUR',
              available: true,
              balances: balances
                ? [
                    {
                      quantity: '1234.56',
                      currency: 'EUR',
                      type: 'CLBD',
                      observed_at: '2026-09-20T10:00:00Z',
                      source_time: null,
                      reference_date: null,
                    },
                  ]
                : [],
            },
          ],
        });
      if (route === 'journal')
        return ok({ operations: [], next_cursor: null, summary: [], summary_next_cursor: null });
      if (route === 'account-balances')
        return ok({
          balances: [7, 8].map((id) => ({
            account_id: mockId(id),
            quantity: '0',
            natural_quantity: '0',
            ledger_version: String(version),
            asset,
            accounting_role: 'asset',
            presentation: 'ledger',
            posting_sign_convention: 'debit_positive',
          })),
        });
      if (route === 'valuation') return ok({ asset, date: '2026-09-20', rates: [] });
      if (route === 'tags') return ok({ tags: [], next_cursor: null });
      if (route === 'entry-choices') {
        const choices =
          url.searchParams.get('kind') === 'tag'
            ? [
                { id: mockId(11), name: 'Synthetic shared tag' },
                { id: mockId(12), name: 'Synthetic personal tag' },
              ]
            : [];
        const search = (url.searchParams.get('search') ?? '').toLowerCase();
        return ok({
          recent: [],
          frequent: [],
          matches: choices.filter((choice) => choice.name.toLowerCase().includes(search)),
          next_cursor: null,
        });
      }
      if (route === 'accounts')
        return ok({
          accounts: [account(7, 'Everyday · EUR'), account(8, 'Savings · EUR')],
          next_cursor: null,
        });
      if (route === 'categories')
        return ok({
          categories: [
            { id: mockId(9), name: 'Everyday spending', direction: 'expense', version: 1 },
            { id: mockId(10), name: 'Salary', direction: 'income', version: 1 },
          ],
          next_cursor: null,
        });
      if (route === 'bank-review')
        return ok({
          items: connected
            ? [
                {
                  id: mockId(6),
                  connection_id: mockId(5),
                  name: 'Everyday account · Synthetic',
                  currency: 'EUR',
                  institution_name: 'Synthetic Bank',
                  account_id: mappedAccount,
                  account_name: mappedAccount ? 'Everyday · EUR' : null,
                  available: true,
                  expired: scenario === 'expired',
                  sync_interval_hours: interval,
                  version: settingsVersion,
                  last_synced_at: null,
                  next_sync_at: null,
                  sync_failed: failed,
                  pending_count: String(
                    [...runs.values()].some((r) => r.state === 'ready')
                      ? rows.filter((r) => r.status === 'BOOK' && !decisions.has(r.id)).length
                      : 0,
                  ),
                  history_incomplete: [...runs.values()].some((r) => r.state !== 'ready'),
                  comparison:
                    balances && mappedAccount
                      ? {
                          matches: false,
                          difference: '1234.56',
                          bank_quantity: '1234.56',
                          ledger_quantity: '0',
                          observed_at: '2026-09-20T10:00:00Z',
                          type: 'CLBD',
                        }
                      : null,
                },
              ]
            : [],
          next_cursor: null,
        });
      if (route === `bank-accounts/${mockId(6)}/settings` && method === 'PUT') {
        if (
          scenario === 'no-matching-account' ||
          ![mockId(7), mockId(8)].includes(String(body['account_id']))
        )
          return problem(422, 'validation_failed');
        if (mappedAccount && mappedAccount !== body['account_id'])
          return problem(409, 'idempotency_conflict');
        if (mappedAccount === body['account_id'] && interval === body['sync_interval_hours'])
          return ok({ version: settingsVersion });
        if (body['expected_version'] !== settingsVersion)
          return problem(409, 'idempotency_conflict');
        mappedAccount = String(body['account_id']);
        interval = body['sync_interval_hours'] as number | null;
        settingsVersion++;
        return ok({ version: settingsVersion });
      }
      if (route === 'bank-history') {
        if (method === 'GET') {
          const offset = Number(url.searchParams.get('offset') ?? 0);
          return ok({
            items: [...runs.values()]
              .reverse()
              .slice(offset, offset + 20)
              .map((run) => ({
                ...run,
                pending_count: String(
                  run.state === 'ready'
                    ? rows.filter((r) => r.status === 'BOOK' && !decisions.has(r.id)).length
                    : 0,
                ),
              })),
          });
        }
        if (key && keys.has(key)) return ok(keys.get(key));
        const id = mockId(1000 + runs.size);
        runs.set(id, {
          id,
          account_link_id: mockId(6),
          state: 'loading',
          page: 0,
          row_count: 0,
          date_from: typeof body['date_from'] === 'string' ? body['date_from'] : null,
          earliest_date: null,
          latest_date: null,
          account_id: mappedAccount,
          has_opening: false,
        });
        if (key) keys.set(key, { id });
        return ok({ id });
      }
      const match = /^bank-history\/([^/]+)(?:\/(fetch|apply))?$/.exec(route);
      const run = match ? runs.get(match[1]!) : undefined;
      if (!run) return problem(404, 'not_found');
      const availableRows = rows.filter(
        (row) => !run.date_from || !row.date || row.date >= run.date_from,
      );
      if (match?.[2] === 'fetch') {
        if (scenario === 'expired') return problem(409, 'bank_connection_expired');
        if (scenario === 'fetch-error' && run.page === 1 && !failed) {
          failed = true;
          run.state = 'error';
          return problem(503, 'bank_provider_unavailable');
        }
        if (body['page'] === run.page && run.state !== 'ready' && run.state !== 'limited') {
          run.page++;
          run.row_count = Math.min(availableRows.length, run.page * 40);
          run.state =
            scenario === 'limited'
              ? 'limited'
              : run.row_count === availableRows.length
                ? 'ready'
                : 'loading';
          const dates = availableRows
            .slice(0, run.row_count)
            .flatMap((row) => (row.date ? [row.date] : []))
            .sort();
          run.earliest_date = dates[0] ?? null;
          run.latest_date = dates.at(-1) ?? null;
        }
        return ok({ id: run.id });
      }
      if (match?.[2] === 'apply') {
        const command = JSON.stringify([run.id, body]);
        if (key && keys.has(key))
          return applyCommands.get(key) === command
            ? ok(keys.get(key))
            : problem(409, 'idempotency_conflict');
        if (
          body['reviewed'] !== true ||
          body['opening'] !== 'unchanged' ||
          run.state !== 'ready' ||
          body['ledger_version'] !== String(version) ||
          ![mockId(7), mockId(8)].includes(String(body['account_id']))
        )
          return problem(409, 'import_conflict');
        if (run.account_id && run.account_id !== body['account_id'])
          return problem(409, 'import_conflict');
        const chosen = body['decisions'];
        if (!Array.isArray(chosen) || chosen.length === 0 || chosen.length > 50)
          return problem(400, 'validation_failed');
        const selections: {
          row_id: string;
          kind: string;
          category_id?: string;
          journal_entry_id?: unknown;
          revision_id?: unknown;
        }[] = [];
        for (const value of chosen as unknown[]) {
          if (!value || typeof value !== 'object') return problem(400, 'validation_failed');
          const candidate = value as Record<string, unknown>;
          if (
            typeof candidate['row_id'] !== 'string' ||
            typeof candidate['kind'] !== 'string' ||
            (candidate['category_id'] !== undefined && typeof candidate['category_id'] !== 'string')
          )
            return problem(400, 'validation_failed');
          const item = {
            row_id: candidate['row_id'],
            kind: candidate['kind'],
            journal_entry_id: candidate['journal_entry_id'],
            revision_id: candidate['revision_id'],
            ...(candidate['category_id'] === undefined
              ? {}
              : { category_id: candidate['category_id'] }),
          };
          selections.push(item);
          const row = availableRows.find((row) => row.id === item.row_id);
          if (
            !row ||
            row.status !== 'BOOK' ||
            !['skip', 'link', 'expense', 'income', 'transfer'].includes(item.kind)
          )
            return problem(400, 'validation_failed');
          if (decisions.has(row.id)) return problem(409, 'idempotency_conflict');
          if (
            item.kind === 'link' &&
            !matches(row).some(
              (m) =>
                m.journal_entry_id === item.journal_entry_id && m.revision_id === item.revision_id,
            )
          )
            return problem(400, 'validation_failed');
          if (item.kind !== 'skip' && row.amount === '0') return problem(400, 'validation_failed');
          if (
            ['expense', 'income'].includes(item.kind) &&
            (!item.category_id || item.kind !== row.direction)
          )
            return problem(400, 'validation_failed');
        }
        for (const item of selections) {
          decisions.set(
            item.row_id,
            item.kind === 'skip' ? 'skipped' : item.kind === 'link' ? 'linked' : 'imported',
          );
          if (item.kind === 'link')
            links.set(item.row_id, {
              journal_entry_id: String(item.journal_entry_id),
              revision_id: String(item.revision_id),
            });
        }
        run.account_id = String(body['account_id']);
        if (selections.some((item) => item.kind !== 'skip' && item.kind !== 'link')) version++;
        if (key) {
          keys.set(key, { id: run.id });
          applyCommands.set(key, command);
        }
        return ok({ id: run.id });
      }
      const offset = Number(url.searchParams.get('offset') ?? 0);
      if (!Number.isInteger(offset) || offset < 0) return problem(400, 'validation_failed');
      const visible = availableRows
        .slice(0, run.row_count)
        .filter(
          (row) =>
            url.searchParams.get('pending_only') !== 'true' ||
            (row.status === 'BOOK' && !decisions.has(row.id)),
        );
      return ok({
        ...run,
        account_id: mappedAccount ?? run.account_id,
        row_count: url.searchParams.get('pending_only') === 'true' ? visible.length : run.row_count,
        ledger_version: String(version),
        rows: visible.slice(offset, offset + 50).map((row) => ({
          ...row,
          suggestion:
            row.direction === 'expense' ? { category_id: mockId(9), source: 'history' } : null,
          overlap: row.overlap && url.searchParams.has('account_id'),
          matches: url.searchParams.has('account_id') ? matches(row) : [],
          next_matches_offset: null,
          journal_entry_id: links.get(row.id)?.journal_entry_id ?? null,
          revision_id: links.get(row.id)?.revision_id ?? null,
          linked: decisions.get(row.id) === 'linked',
          decision:
            decisions.get(row.id) === 'linked'
              ? 'imported'
              : (decisions.get(row.id) ?? row.decision),
        })),
      });
    },
  };
}
