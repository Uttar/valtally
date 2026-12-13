export type OpeningAccountRole = 'asset' | 'liability';

export type CanonicalQuantityOutcome =
  { readonly ok: true; readonly atoms: bigint } | { readonly ok: false };

export const OPENING_QUANTITY_PATTERN =
  '^(?:0|-?(?:[1-9][0-9]*(?:\\.[0-9]*[1-9])?|0\\.[0-9]*[1-9]))$';
export const OPENING_QUANTITY_MAX_LENGTH = 110;
const NONZERO_CANONICAL_DECIMAL = new RegExp(OPENING_QUANTITY_PATTERN);
const MAX_ATOMIC_DIGITS = 78;

export function parseCanonicalQuantity(
  quantity: string,
  decimalPlaces: number,
): CanonicalQuantityOutcome {
  if (!Number.isInteger(decimalPlaces) || decimalPlaces < 0 || decimalPlaces > 30) {
    return { ok: false };
  }
  if (quantity !== '0' && !NONZERO_CANONICAL_DECIMAL.test(quantity)) {
    return { ok: false };
  }

  const negative = quantity.startsWith('-');
  const unsigned = negative ? quantity.slice(1) : quantity;
  const [integer = '', fraction = ''] = unsigned.split('.');
  if (fraction.length > decimalPlaces) {
    return { ok: false };
  }

  const unsignedAtoms =
    `${integer}${fraction.padEnd(decimalPlaces, '0')}`.replace(/^0+/, '') || '0';
  if (unsignedAtoms.length > MAX_ATOMIC_DIGITS) {
    return { ok: false };
  }
  const atoms = BigInt(unsignedAtoms);
  return { ok: true, atoms: negative ? -atoms : atoms };
}

export function formatAtomicQuantity(atoms: bigint, decimalPlaces: number): string {
  if (!Number.isInteger(decimalPlaces) || decimalPlaces < 0 || decimalPlaces > 30) {
    throw new Error('invalid asset precision');
  }
  if (atoms === 0n) {
    return '0';
  }

  const negative = atoms < 0n;
  const digits = (negative ? -atoms : atoms).toString().padStart(decimalPlaces + 1, '0');
  if (decimalPlaces === 0) {
    return `${negative ? '-' : ''}${digits}`;
  }

  const integer = digits.slice(0, -decimalPlaces);
  const fraction = digits.slice(-decimalPlaces).replace(/0+$/, '');
  return `${negative ? '-' : ''}${integer}${fraction.length === 0 ? '' : `.${fraction}`}`;
}

export function openingPostingQuantities(
  role: OpeningAccountRole,
  naturalQuantity: bigint,
): { readonly user: bigint; readonly equity: bigint } {
  const user = role === 'asset' ? naturalQuantity : -naturalQuantity;
  return { user, equity: -user };
}

export function transactionPostingQuantities(
  direction: 'expense' | 'income',
  atoms: bigint,
): { readonly user: bigint; readonly category: bigint } {
  const user = direction === 'expense' ? -atoms : atoms;
  return { user, category: -user };
}
