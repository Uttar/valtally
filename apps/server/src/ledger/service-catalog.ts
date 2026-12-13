// tenancy-family: ledger
import type { Transaction } from 'kysely';
import type { DatabaseSchema } from '../database.js';
import catalogData from './catalog/providers.json' with { type: 'json' };
import supplementalCatalogData from './catalog/providers-supplemental.json' with { type: 'json' };

export type ProviderKind = 'bank' | 'exchange' | 'fintech' | 'other';
export interface CatalogProvider {
  readonly code: string;
  readonly name: string;
  readonly kind: ProviderKind;
  readonly category: string;
  readonly subtype: string;
  readonly region: string;
  readonly domain: string;
  readonly website: string;
  readonly aliases: readonly string[];
  readonly priority: string;
  readonly icon_url: string | null;
}
export const serviceCatalog: readonly CatalogProvider[] = [
  ...(catalogData as readonly CatalogProvider[]),
  ...(supplementalCatalogData as readonly CatalogProvider[]),
].sort((a, b) => (a.code < b.code ? -1 : a.code > b.code ? 1 : 0));
const byCode = new Map(serviceCatalog.map((provider) => [provider.code, provider]));
export function catalogProvider(code: string) {
  return byCode.get(code);
}
export function customProviderId(code: string): string | undefined {
  const match = /^custom\.([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i.exec(
    code,
  );
  return match?.[1]?.toLowerCase();
}
export function foldProviderSearch(value: string) {
  return value.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase();
}
export async function listServiceProviders(
  trx: Transaction<DatabaseSchema>,
  space: string,
  page: { cursor?: string; limit: number; search?: string },
) {
  const cursor = page.cursor ?? '',
    search = foldProviderSearch(page.search?.trim() ?? '');
  const shared = serviceCatalog
    .filter(
      (p) =>
        p.code > cursor &&
        foldProviderSearch([p.name, p.code, p.region, p.category, ...p.aliases].join(' ')).includes(
          search,
        ),
    )
    .slice(0, page.limit + 1)
    .map((p) => ({ ...p, id: null, version: 0, archived: false, custom: false }));
  let query = trx
    .selectFrom('service_providers')
    .selectAll()
    .where('financial_space_id', '=', space)
    .where((eb) =>
      eb(eb.fn<string>('concat', [eb.cast(eb.val('custom.'), 'text'), eb.ref('id')]), '>', cursor),
    )
    .orderBy('id')
    .limit(page.limit + 1);
  if (page.search?.trim()) {
    const pattern = '%' + page.search.trim().replace(/[\\%_]/g, '\\$&') + '%';
    query = query.where((eb) =>
      eb.or([
        eb('name', 'ilike', pattern),
        eb(
          eb.fn<string>('concat', [eb.cast(eb.val('custom.'), 'text'), eb.ref('id')]),
          'ilike',
          pattern,
        ),
      ]),
    );
  }
  const local = (await query.execute()).map((p) => ({
    id: p.id,
    code: 'custom.' + p.id,
    name: p.name,
    kind: p.kind,
    version: p.version,
    archived: p.archived,
    custom: true,
    category: '',
    subtype: '',
    region: '',
    domain: '',
    website: '',
    aliases: [] as string[],
    priority: '',
    icon_url: null,
  }));
  const combined = [...shared, ...local].sort((a, b) =>
    a.code < b.code ? -1 : a.code > b.code ? 1 : 0,
  );
  return {
    items: combined.slice(0, page.limit),
    next_cursor: combined.length > page.limit ? combined[page.limit - 1]!.code : null,
  };
}
export async function serviceBrand(
  trx: Transaction<DatabaseSchema>,
  space: string,
  code: string,
  customId: string | null,
) {
  const known = catalogProvider(code);
  if (known) return { provider_name: known.name, provider_icon_url: known.icon_url };
  const id = customId;
  const custom = id
    ? await trx
        .selectFrom('service_providers')
        .select('name')
        .where('financial_space_id', '=', space)
        .where('id', '=', id)
        .executeTakeFirst()
    : undefined;
  return { provider_name: custom?.name ?? code, provider_icon_url: null };
}
