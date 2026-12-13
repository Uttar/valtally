import { transformAsync } from '@babel/core';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import config from '../../vite.config.js';

type Descriptor = Record<string, { type?: string; value?: unknown }>;
function descriptors(value: unknown): Descriptor[] {
  if (!value || typeof value !== 'object') return [];
  if (Array.isArray(value)) return value.flatMap(descriptors);
  const node = value as Record<string, unknown>;
  const found: Descriptor[] = [];
  if (node['type'] === 'ObjectExpression' && Array.isArray(node['properties'])) {
    const properties = Object.fromEntries(
      node['properties'].flatMap(
        (property: {
          key?: { name?: string; value?: string };
          value?: { type?: string; value?: unknown };
        }) => {
          const key = property.key?.name ?? property.key?.value;
          return key ? [[key, property.value]] : [];
        },
      ),
    ) as Descriptor;
    if (properties['defaultMessage']) found.push(properties);
  }
  return [...found, ...Object.values(node).flatMap(descriptors)];
}

it('the shipped integration sources give every message a runtime ID, including loaded crypto settings', async () => {
  // Exercise the real pre-transform: a descriptor passed through f({...}) previously
  // bypassed FormatJS and crashed the page only after a connection's settings loaded.
  const plugin = config.plugins?.[0] as {
    transform(code: string, id: string): Promise<{ code: string } | null>;
  };
  let count = 0;
  for (const name of [
    'crypto/settings.tsx',
    'crypto/review.tsx',
    'integrations/messages.ts',
    'integrations/review-messages.ts',
  ]) {
    const path = fileURLToPath(new URL(`../plugins/${name}`, import.meta.url));
    const transformed = await plugin.transform(await readFile(path, 'utf8'), path);
    expect(transformed).not.toBeNull();
    const parsed = await transformAsync(transformed!.code, {
      ast: true,
      code: false,
      babelrc: false,
      configFile: false,
      parserOpts: { plugins: ['typescript', 'jsx'] },
    });
    for (const message of descriptors(parsed?.ast)) {
      expect(message['id']?.value, `${name}: ${String(message['defaultMessage']?.value)}`).toEqual(
        expect.stringMatching(/^[A-Za-z0-9+/]{6}$/),
      );
      count++;
    }
  }
  expect(count).toBeGreaterThan(20);
});
