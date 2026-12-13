import { describe, expect, it } from 'vitest';

import { lazyCatalogViolations, type OutputGraphChunk } from './lazy-catalog-output.js';

const CATALOG = '/locales/compiled/ru.json';
const OTHER_CATALOG = '/locales/compiled/en-XA.json';

function chunk(
  fileName: string,
  options: Partial<Omit<OutputGraphChunk, 'fileName'>> = {},
): OutputGraphChunk {
  return {
    fileName,
    isEntry: false,
    modules: {},
    imports: [],
    dynamicImports: [],
    ...options,
  };
}

describe('the compiled-catalog output graph', () => {
  it('rejects a catalog in the entry transitive static graph', () => {
    const graph = [
      chunk('entry.js', { isEntry: true, imports: ['registry.js'] }),
      chunk('registry.js', { imports: ['ru.js'] }),
      chunk('ru.js', { modules: { [`/workspace${CATALOG}`]: {} } }),
    ];

    expect(lazyCatalogViolations(graph, [CATALOG])).toEqual([{ kind: 'eager', catalog: CATALOG }]);
  });

  it('rejects two catalogs owned by the same selected dynamic chunk', () => {
    const graph = [
      chunk('entry.js', { isEntry: true, imports: ['registry.js'] }),
      chunk('registry.js', { dynamicImports: ['locales.js'] }),
      chunk('locales.js', {
        modules: {
          [`/workspace${CATALOG}`]: {},
          [`/workspace${OTHER_CATALOG}`]: {},
        },
      }),
    ];

    expect(lazyCatalogViolations(graph, [CATALOG, OTHER_CATALOG])).toEqual([
      { kind: 'not_isolated', catalog: CATALOG },
      { kind: 'not_isolated', catalog: OTHER_CATALOG },
    ]);
  });

  it('rejects a selected dynamic wrapper that statically loads two catalogs', () => {
    const graph = [
      chunk('entry.js', { isEntry: true, imports: ['registry.js'] }),
      chunk('registry.js', { dynamicImports: ['locales.js'] }),
      chunk('locales.js', { imports: ['ru.js', 'en-XA.js'] }),
      chunk('ru.js', { modules: { [`/workspace${CATALOG}`]: {} } }),
      chunk('en-XA.js', { modules: { [`/workspace${OTHER_CATALOG}`]: {} } }),
    ];

    expect(lazyCatalogViolations(graph, [CATALOG, OTHER_CATALOG])).toEqual([
      { kind: 'not_isolated', catalog: CATALOG },
      { kind: 'not_isolated', catalog: OTHER_CATALOG },
    ]);
  });

  it('accepts one catalog in each selected dynamic load closure', () => {
    const graph = [
      chunk('entry.js', { isEntry: true, imports: ['registry.js'] }),
      chunk('registry.js', { dynamicImports: ['ru.js', 'en-XA.js'] }),
      chunk('ru.js', { modules: { [`/workspace${CATALOG}`]: {} } }),
      chunk('en-XA.js', { modules: { [`/workspace${OTHER_CATALOG}`]: {} } }),
    ];

    expect(lazyCatalogViolations(graph, [CATALOG, OTHER_CATALOG])).toEqual([]);
  });
});
