// tenancy-family: budgeting
import { sql, type Transaction } from 'kysely';
import type { DatabaseSchema } from '../../database.js';
import type { SpacesService } from '../../access/spaces.js';
import { readResourceCreationTimes } from '../../commands/results.js';
import { readBudgetOverviewFlows } from '../../ledger/budget-actuals.js';
import { readReportVersion } from '../../ledger/reports.js';
import { formatAtomicQuantity, parseCanonicalQuantity } from '../../ledger/opening-amount.js';
import { convertAtoms } from '../../assets/valuation.js';
import { assetBody } from '../../http/views.js';
import { readValuation, resolveValuation } from '../../reporting/valuation.js';
import { readDatedQuotes, resolveDatedQuotes } from '../../reporting/dated-valuation.js';
import { listBudgetSchedules } from '../calendar/service.js';
import { monthRange, readBudgetMembers } from './service.js';

export function localDate(at: Date, timezone: string) {
  const parts = new Intl.DateTimeFormat('en', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(at);
  return ['year', 'month', 'day']
    .map((kind) => parts.find((p) => p.type === kind)!.value)
    .join('-');
}
export function planValuationDate(start: string, created: Date | undefined, timezone: string) {
  if (!created) return null;
  const date = localDate(created, timezone);
  return start < date ? start : date;
}
export async function readBudgetOverview(
  trx: Transaction<DatabaseSchema>,
  spaces: Pick<SpacesService, 'isMember' | 'readInContext'>,
  actorId: string,
  spaceId: string,
  month: string,
  mode: 'month' | 'year',
  calendarAvailable: boolean,
) {
  monthRange(month);
  const ledger_version = await readReportVersion(trx, spaceId);
  const input = await readValuation(trx, spaces, actorId, spaceId);
  const space = await spaces.readInContext(trx, spaceId);
  if (!input || !space) return undefined;
  const year = month.slice(0, 4),
    from = `${year}-01-01`,
    end = `${String(Number(year) + 1).padStart(4, '0')}-01-01`;
  const records = await trx
    .selectFrom('budget_allocations as b')
    .innerJoin('categories as c', (j) =>
      j
        .onRef('c.financial_space_id', '=', 'b.financial_space_id')
        .onRef('c.id', '=', 'b.category_id'),
    )
    .selectAll('b')
    .select(['c.name', 'c.direction'])
    .select(sql<string>`b.start_date::text`.as('start_date'))
    .select(sql<string>`b.end_date::text`.as('end_date'))
    .where('b.financial_space_id', '=', spaceId)
    .where('b.start_date', '>=', from)
    .where('b.start_date', '<', end)
    .orderBy('b.start_date')
    .orderBy('b.id')
    .execute();
  const membersByBudget = await readBudgetMembers(
    trx,
    spaceId,
    records.map((b) => b.id),
  );
  const created = await readResourceCreationTimes(
    trx,
    spaceId,
    'setBudget',
    records.map((b) => b.id),
  );
  const allocations = records.map((b) => ({
    ...b,
    month: b.start_date.slice(0, 7),
    members: membersByBudget.get(b.id) ?? [],
    valuation_date: planValuationDate(b.start_date, created.get(b.id), b.timezone),
  }));
  const allMembers = [...new Set(allocations.flatMap((b) => b.members.map((m) => m.id)))];
  const months =
    mode === 'year'
      ? Array.from({ length: 12 }, (_, i) => `${year}-${String(i + 1).padStart(2, '0')}`)
      : [month];
  const through = input.date < `${year}-12-31` ? input.date : `${year}-12-31`;
  const next = new Date(`${through}T00:00:00Z`);
  next.setUTCDate(next.getUTCDate() + 1);
  const flows =
    from > input.date
      ? []
      : await readBudgetOverviewFlows(
          trx,
          spaceId,
          allMembers,
          mode === 'year' ? from : `${month}-01`,
          mode === 'year'
            ? next.toISOString().slice(0, 10)
            : month > input.date.slice(0, 7)
              ? `${month}-01`
              : month === input.date.slice(0, 7)
                ? next.toISOString().slice(0, 10)
                : monthRange(month).end,
        );
  const scheduled: {
    id: string;
    date: string;
    category_id: string;
    asset_id: string;
    quantity: string;
    valuation_date: string | null;
  }[] = [];
  if (calendarAvailable && mode === 'month' && allMembers.length) {
    let cursor: string | undefined;
    do {
      const page = await listBudgetSchedules(trx, spaceId, month, cursor, allMembers);
      const dates = await readResourceCreationTimes(
        trx,
        spaceId,
        'setSchedule',
        page.schedules.map((s) => s.id),
      );
      for (const schedule of page.schedules) {
        const command = schedule.transaction;
        const flow =
          'direction' in command
            ? {
                category_id: command.categoryId,
                asset_id: command.amount.assetId,
                quantity: command.amount.quantity,
              }
            : command.fee;
        if (!flow) continue;
        const valuation_date = planValuationDate(
          `${month}-01`,
          dates.get(schedule.id),
          space.timezone,
        );
        for (const occurrence of schedule.occurrences)
          if (occurrence.status !== 'skipped')
            scheduled.push({
              id: `${schedule.id}/${occurrence.effective_date}`,
              date: occurrence.effective_date,
              ...flow,
              valuation_date,
            });
      }
      cursor = page.next_cursor ?? undefined;
    } while (cursor);
  }
  const requests = [
    ...flows.map((f) => ({ date: f.date, assetIds: [f.asset_id] })),
    ...allocations
      .filter((b) => months.includes(b.month) && b.valuation_date)
      .map((b) => ({ date: b.valuation_date!, assetIds: [b.asset_id] })),
    ...scheduled
      .filter((p) => p.valuation_date)
      .map((p) => ({ date: p.valuation_date!, assetIds: [p.asset_id] })),
  ];
  const quotes = await readDatedQuotes(trx, spaceId, space.timezone, input, requests);
  return {
    input,
    timezone: space.timezone,
    ledger_version,
    allocations,
    flows,
    scheduled,
    months,
    quotes,
    mode,
    calendarAvailable,
  };
}

export async function resolveBudgetOverview(
  snapshot: NonNullable<Awaited<ReturnType<typeof readBudgetOverview>>>,
) {
  const { input, allocations, flows, scheduled, months, mode } = snapshot;
  const quotes = await resolveDatedQuotes(input, snapshot.quotes);
  const current = await resolveValuation(input);
  const assets = new Map(input.assets.map((asset) => [asset.id, asset]));
  const currentQuotes = new Map(current!.rates.map((row) => [row.asset.id, row.quote]));
  const missing = new Set<string>();
  const provenance = new Map<string, { asset_id: string; source: string; date: string }>();
  const format = (atoms: bigint) => formatAtomicQuantity(atoms, input.target.decimalPlaces);
  const value = (atoms: bigint, assetId: string, date: string | null) => {
    const asset = assets.get(assetId)!;
    if (
      assetId === input.target.id ||
      (asset.kind === 'fiat' && input.target.kind === 'fiat' && asset.code === input.target.code)
    )
      return convertAtoms(atoms, asset.decimalPlaces, input.target.decimalPlaces, '1');
    if (atoms === 0n) return 0n;
    const quote =
      (date ? quotes.get(date)?.get(assetId)?.quote : undefined) ?? currentQuotes.get(assetId);
    if (!quote) {
      missing.add(asset.code);
      return 0n;
    }
    provenance.set(`${assetId}/${quote.date}/${quote.source}`, {
      asset_id: assetId,
      source: quote.source,
      date: quote.date,
    });
    return convertAtoms(
      atoms,
      asset.decimalPlaces,
      input.target.decimalPlaces,
      quote.rate,
      quote.inverse,
      quote.basis,
    );
  };
  // The same entry/date/asset rounding cell as existing budgets, after selecting category allocations.
  const totals = (rows: typeof flows, includeDays = false) => {
    const cells = new Map<string, { date: string; asset_id: string; atoms: bigint }>();
    for (const row of rows) {
      const key = `${row.entry_id}/${row.date}/${row.asset_id}`;
      const prior = cells.get(key);
      cells.set(key, {
        date: row.date,
        asset_id: row.asset_id,
        atoms: (prior?.atoms ?? 0n) + BigInt(row.atoms),
      });
    }
    const days = new Map<string, bigint>();
    let total = 0n;
    for (const cell of cells.values()) {
      const amount = value(cell.atoms, cell.asset_id, cell.date);
      total += amount;
      if (includeDays) days.set(cell.date, (days.get(cell.date) ?? 0n) + amount);
    }
    return {
      actual: format(total),
      daily: [...days]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([date, amount]) => ({ date, amount: format(amount) })),
    };
  };
  const paymentRows = (members: Set<string>) =>
    [
      ...new Map(
        scheduled.filter((p) => members.has(p.category_id)).map((p) => [p.id, p]),
      ).values(),
    ].map((p) => {
      const asset = assets.get(p.asset_id)!;
      const parsed = parseCanonicalQuantity(p.quantity, asset.decimalPlaces);
      if (!parsed.ok) throw new Error('invalid saved schedule amount');
      return {
        id: p.id,
        date: p.date,
        amount: format(value(parsed.atoms, p.asset_id, p.valuation_date)),
      };
    });
  const byMonth = Map.groupBy(flows, (row) => row.date.slice(0, 7));
  const byCategory = new Map(
    [...byMonth].map(([month, rows]) => [month, Map.groupBy(rows, (row) => row.category_id)]),
  );
  // Multi-category scopes must retain the snapshot's first-seen rate and missing-asset order.
  const order = new Map(flows.map((row, i) => [row, i]));
  const select = (month: string, members: Set<string>) => {
    const categories = byCategory.get(month);
    if (!categories || !members.size) return [];
    if (members.size === 1) return categories.get(members.values().next().value!) ?? [];
    if (members.size * 2 >= categories.size)
      return byMonth.get(month)!.filter((row) => members.has(row.category_id));
    return [...members]
      .flatMap((id) => categories.get(id) ?? [])
      .sort((a, b) => order.get(a)! - order.get(b)!);
  };
  // Keep valuation completeness, archive rows and category unions independent for each side.
  const summarize = (plansForDirection: typeof allocations) => {
    missing.clear();
    provenance.clear();
    const active = plansForDirection.filter((b) => !b.archived);
    const plansByRoot = Map.groupBy(active, (b) => b.category_id);
    const scopes = new Map<string, Map<string, Set<string>>>();
    const groups = [...plansByRoot].map(([id, plans]) => {
      const scope = new Map<string, Set<string>>();
      scopes.set(id, scope);
      const periods = months.map((month) => {
        const saved = plans.filter((b) => b.month === month);
        // A missing monthly plan retains the explicitly selected year's category scope and is labelled uncovered.
        const members = new Set(
          (saved.length ? saved : plans).flatMap((b) => b.members.map((m) => m.id)),
        );
        scope.set(month, members);
        const actual = totals(select(month, members), mode === 'month');
        return {
          month,
          plan: saved.length
            ? format(
                saved.reduce(
                  (n, b) => n + value(BigInt(b.limit_atoms), b.asset_id, b.valuation_date),
                  0n,
                ),
              )
            : null,
          actual: month > input.date.slice(0, 7) ? null : actual.actual,
          daily: actual.daily,
          payments: mode === 'month' ? paymentRows(members) : [],
          allocation_ids: saved.map((b) => b.id),
        };
      });
      return {
        id,
        name: plans[0]!.name,
        members: [
          ...new Map(
            plans
              .flatMap((b) => b.members)
              .filter((m) => mode === 'year' || scope.get(months[0]!)!.has(m.id))
              .map((m) => [m.id, m]),
          ).values(),
        ],
        periods,
      };
    });
    const summary = months.map((month) => {
      const members = new Set([...scopes.values()].flatMap((s) => [...s.get(month)!]));
      const saved = active.filter((b) => b.month === month);
      const planned = new Set(saved.flatMap((b) => b.members.map((m) => m.id)));
      const selected = select(month, members);
      const actual = totals(selected, mode === 'month');
      return {
        month,
        plan: saved.length
          ? format(
              saved.reduce(
                (n, b) => n + value(BigInt(b.limit_atoms), b.asset_id, b.valuation_date),
                0n,
              ),
            )
          : null,
        actual: month > input.date.slice(0, 7) ? null : actual.actual,
        uncovered_actual:
          month > input.date.slice(0, 7)
            ? null
            : totals(selected.filter((f) => !planned.has(f.category_id))).actual,
        daily: actual.daily,
        payments: mode === 'month' ? paymentRows(members) : [],
        budget_count: saved.length,
      };
    });
    const activeMissing = [...missing];
    const activeRates = [...provenance.values()];
    const rows = plansForDirection
      .filter((b) => months.includes(b.month))
      .map((b) => {
        missing.clear();
        const asset = assets.get(b.asset_id)!;
        const actual = totals(select(b.month, new Set(b.members.map((member) => member.id))));
        const plan = format(value(BigInt(b.limit_atoms), b.asset_id, b.valuation_date));
        return {
          complete: missing.size === 0,
          missing_assets: [...missing],
          id: b.id,
          category_id: b.category_id,
          name: b.name,
          month: b.month,
          version: b.version,
          archived: b.archived,
          asset: assetBody(asset),
          limit: formatAtomicQuantity(BigInt(b.limit_atoms), asset.decimalPlaces),
          members: b.members,
          valuation_date: b.valuation_date,
          plan,
          actual: b.month > input.date.slice(0, 7) ? null : actual.actual,
        };
      });
    return {
      complete: activeMissing.length === 0,
      missing_assets: activeMissing,
      rates: activeRates,
      months: summary,
      groups,
      allocations: rows,
    };
  };
  return {
    asset: assetBody(input.target),
    cutoff: input.now.toISOString(),
    today: input.date,
    timezone: snapshot.timezone,
    ledger_version: snapshot.ledger_version,
    calendar_available: snapshot.calendarAvailable,
    ...summarize(allocations.filter((b) => b.direction === 'expense')),
    income: summarize(allocations.filter((b) => b.direction === 'income')),
  };
}
