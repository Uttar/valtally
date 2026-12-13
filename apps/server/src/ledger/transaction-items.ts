// tenancy-family: ledger
import type { Transaction } from 'kysely';
import type { DatabaseSchema } from '../database.js';
import { parseCanonicalQuantity, formatAtomicQuantity } from './opening-amount.js';

/** Receipt amounts are authoritative; optional quantity/price never silently overwrite them. */
export interface TransactionItem {
  readonly name: string;
  readonly amount: string;
  readonly category_id?: string;
  readonly quantity?: string;
  readonly unit?: string;
  readonly unit_price?: string;
  readonly discount?: string;
}
export const MAX_TRANSACTION_ITEMS = 200;
export function canonicalItems(items: readonly TransactionItem[]) {
  return items.map((i) => [
    i.name,
    i.amount,
    i.category_id ?? null,
    i.quantity ?? null,
    i.unit ?? null,
    i.unit_price ?? null,
    i.discount ?? null,
  ]);
}
export function allocateItems(
  items: readonly TransactionItem[],
  total: bigint,
  scale: number,
  category: string,
) {
  if (
    !Array.isArray(items) ||
    items.length > MAX_TRANSACTION_ITEMS ||
    Buffer.byteLength(JSON.stringify(items), 'utf8') > 64000
  )
    return undefined;
  const amounts = new Map<string, bigint>();
  let detailed = 0n;
  for (const i of items as readonly TransactionItem[]) {
    if (
      !i ||
      typeof i !== 'object' ||
      Object.keys(i).some(
        (k) =>
          !['name', 'amount', 'category_id', 'quantity', 'unit', 'unit_price', 'discount'].includes(
            k,
          ),
      ) ||
      typeof i.name !== 'string' ||
      !i.name.trim() ||
      i.name.length > 240 ||
      i.name.includes('\u0000') ||
      /[\p{Cs}]/u.test(i.name) ||
      typeof i.amount !== 'string' ||
      i.amount.length > 110 ||
      (i.category_id !== undefined &&
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(i.category_id)) ||
      (i.unit !== undefined &&
        (typeof i.unit !== 'string' ||
          !i.unit.trim() ||
          i.unit.length > 24 ||
          i.unit.includes('\u0000') ||
          /[\p{Cs}]/u.test(i.unit)))
    )
      return undefined;
    const amount = parseCanonicalQuantity(i.amount, scale);
    if (!amount.ok || amount.atoms < 0n) return undefined;
    for (const value of [i.unit_price, i.discount]) {
      if (value === undefined) continue;
      if (typeof value !== 'string' || value.length > 110) return undefined;
      const parsed = parseCanonicalQuantity(value, scale);
      if (!parsed.ok || parsed.atoms < 0n) return undefined;
    }
    if (i.quantity !== undefined) {
      if (typeof i.quantity !== 'string' || i.quantity.length > 40) return undefined;
      const quantity = parseCanonicalQuantity(i.quantity, 6);
      if (!quantity.ok || quantity.atoms <= 0n) return undefined;
    }
    detailed += amount.atoms;
    const id = i.category_id ?? category;
    amounts.set(id, (amounts.get(id) ?? 0n) + amount.atoms);
  }
  if (detailed > total) return undefined;
  amounts.set(category, (amounts.get(category) ?? 0n) + total - detailed);
  return {
    remainder: total - detailed,
    allocations: [...amounts].filter(([, a]) => a > 0n).sort(([a], [b]) => a.localeCompare(b)),
  };
}
export async function writeRevisionItems(
  trx: Transaction<DatabaseSchema>,
  space: string,
  revision: string,
  asset: string,
  scale: number,
  items: readonly TransactionItem[],
) {
  if (!items.length) return;
  const atoms = (value: string) => {
    const parsed = parseCanonicalQuantity(value, scale);
    if (!parsed.ok) throw new Error('invalid prepared item');
    return parsed.atoms.toString();
  };
  await trx
    .insertInto('journal_revision_items')
    .values(
      items.map((i, index) => ({
        financial_space_id: space,
        revision_id: revision,
        item_index: index,
        asset_id: asset,
        name: i.name,
        amount_atoms: atoms(i.amount),
        category_id: i.category_id ?? null,
        quantity: i.quantity ?? null,
        unit: i.unit ?? null,
        unit_price_atoms: i.unit_price === undefined ? null : atoms(i.unit_price),
        discount_atoms: i.discount === undefined ? null : atoms(i.discount),
      })),
    )
    .execute();
}
export async function readRevisionItems(
  trx: Transaction<DatabaseSchema>,
  space: string,
  revision: string,
  scale: number,
): Promise<TransactionItem[]> {
  return (
    (await readRevisionItemsBatch(trx, space, new Map([[revision, scale]]))).get(revision) ?? []
  );
}
export async function readRevisionItemsBatch(
  trx: Transaction<DatabaseSchema>,
  space: string,
  scales: ReadonlyMap<string, number>,
) {
  const grouped = new Map<string, TransactionItem[]>();
  if (!scales.size) return grouped;
  const rows = await trx
    .selectFrom('journal_revision_items as i')
    .selectAll('i')
    .where('i.financial_space_id', '=', space)
    .where('i.revision_id', 'in', [...scales.keys()])
    .orderBy('i.item_index')
    .execute();
  for (const i of rows) {
    const scale = scales.get(i.revision_id);
    if (scale === undefined) throw new Error('revision item scale unavailable');
    const items = grouped.get(i.revision_id) ?? [];
    items.push({
      name: i.name,
      amount: formatAtomicQuantity(BigInt(i.amount_atoms), scale),
      ...(i.category_id === null ? {} : { category_id: i.category_id }),
      ...(i.quantity === null ? {} : { quantity: i.quantity }),
      ...(i.unit === null ? {} : { unit: i.unit }),
      ...(i.unit_price_atoms === null
        ? {}
        : { unit_price: formatAtomicQuantity(BigInt(i.unit_price_atoms), scale) }),
      ...(i.discount_atoms === null
        ? {}
        : { discount: formatAtomicQuantity(BigInt(i.discount_atoms), scale) }),
    });
    grouped.set(i.revision_id, items);
  }
  return grouped;
}
