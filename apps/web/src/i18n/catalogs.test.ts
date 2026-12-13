import { describe, expect, it } from 'vitest';

import { LOCALE_REGISTRY, SOURCE_LOCALE, localeEntry } from './registry.js';

/**
 * What the registry actually loads, rather than that it has a loader at all.
 *
 * Catalogs are compiled ahead of time, so a loaded message is a pre-parsed ICU syntax
 * tree and not a string the browser parses on arrival. That is what the
 * internationalization contract means by compiled build output, and it is what keeps a
 * message parser off the critical path of a locale switch.
 */

type Shape = 'syntax tree' | 'unparsed string' | 'something else';

function shapeOf(message: unknown): Shape {
  if (typeof message === 'string') {
    return 'unparsed string';
  }
  const isElement = (element: unknown): boolean =>
    typeof element === 'object' &&
    element !== null &&
    typeof (element as { type?: unknown }).type === 'number';
  return Array.isArray(message) && message.length > 0 && message.every(isElement)
    ? 'syntax tree'
    : 'something else';
}

const translated = LOCALE_REGISTRY.filter((entry) => entry.tag !== SOURCE_LOCALE).map(
  (entry) => entry.tag,
);

async function catalogOf(tag: string): Promise<Readonly<Record<string, unknown>>> {
  const entry = localeEntry(tag);
  if (entry === undefined) {
    throw new Error(`no locale is registered under ${tag}`);
  }
  return entry.loadCatalog();
}

describe('the catalogs the registry loads', () => {
  it('fetches nothing for the source locale, whose messages are already in the source', async () => {
    await expect(catalogOf(SOURCE_LOCALE)).resolves.toEqual({});
  });

  it.each(translated)('loads %s as a catalog of pre-parsed messages', async (tag) => {
    const catalog = await catalogOf(tag);
    const entries = Object.entries(catalog);

    expect(entries.length).toBeGreaterThan(0);
    expect(
      entries
        .map(([id, message]) => `${id}: ${shapeOf(message)}`)
        .filter((described) => !described.endsWith(': syntax tree')),
    ).toEqual([]);
  });

  it('generates the two pseudolocales as genuinely different catalogs', async () => {
    const expansion = await catalogOf('en-XA');
    const bidi = await catalogOf('en-XB');

    expect(Object.keys(expansion)).toEqual(Object.keys(bidi));
    expect(JSON.stringify(expansion)).not.toEqual(JSON.stringify(bidi));
  });
});
