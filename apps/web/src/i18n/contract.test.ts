import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { productionLocales } from './registry.js';

/**
 * The registry and the public contract state the same set of locales.
 *
 * The registry owns what a locale is here — its tag, its name, its direction, its
 * catalog. The contract owns what an account or a space may be set to. Those have to be
 * the same list, or the switcher would offer a language the server refuses, and this is
 * where that is caught rather than at a caller.
 */

interface LocaleMember {
  readonly enum?: readonly string[];
}

interface Contract {
  readonly components?: {
    readonly schemas?: Readonly<
      Record<string, { readonly properties?: Record<string, { readonly anyOf?: LocaleMember[] }> }>
    >;
  };
}

const contract = JSON.parse(
  readFileSync(new URL('../../../../openapi/valtally-v1.json', import.meta.url), 'utf8'),
) as Contract;

describe('the locales the registry offers', () => {
  it('are exactly the locales the committed contract accepts for a space', () => {
    // Each member of the union is a single-valued enumeration, which is how the
    // document generator writes a literal.
    const declared = (
      contract.components?.schemas?.['Space']?.properties?.['default_locale']?.anyOf ?? []
    ).flatMap((member) => member.enum ?? []);

    expect(productionLocales().map((entry) => entry.tag)).toEqual(declared);
  });
});
