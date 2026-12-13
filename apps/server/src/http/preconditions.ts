/**
 * Optimistic concurrency for the mutable resources this release exposes.
 *
 * Every one of them carries an integer version that only its own conditional update
 * advances, so an entity tag names an exact state rather than a nearly-exact one, and a
 * stale write is refused by the same statement that would have performed it.
 *
 * Two resources use this today — the owner's interface preference and a financial
 * space's settings — which is the whole of it. It is a pair of functions, not a
 * framework, and it grows only when a third resource actually needs something more.
 */

/** A strong entity tag. Strong, not weak: it represents the exact current state. */
export function versionTag(version: number): string {
  return `"${String(version)}"`;
}

export type Precondition =
  | { readonly kind: 'absent' }
  | { readonly kind: 'version'; readonly version: number }
  | { readonly kind: 'unusable' };

const STRONG_VERSION_TAG = /^"(\d+)"$/;
const POSTGRES_INTEGER_MAX = 2_147_483_647;

/**
 * Reads `If-Match`. Anything that is not a strong tag this server could have issued —
 * a weak tag, a list, `*`, or a repeated header — is unusable rather than ignored, so a
 * caller never gets a write through on a precondition the server did not actually check.
 */
export function readPrecondition(header: string | string[] | undefined): Precondition {
  if (header === undefined) {
    return { kind: 'absent' };
  }
  if (typeof header !== 'string') {
    return { kind: 'unusable' };
  }
  const normalized = header.trim();
  const digits = STRONG_VERSION_TAG.exec(normalized)?.[1];
  if (digits === undefined) {
    return { kind: 'unusable' };
  }

  const version = Number(digits);
  if (
    !Number.isInteger(version) ||
    version < 0 ||
    version > POSTGRES_INTEGER_MAX ||
    versionTag(version) !== normalized
  ) {
    return { kind: 'unusable' };
  }
  return { kind: 'version', version };
}
