import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, existsSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath, URL } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));

test('atlas preparation provides local, escaped implementation evidence and revision provenance', () => {
  execFileSync(process.execPath, ['tools/development/prepare-atlas.js'], { cwd: root });
  const publicRoot = new URL('../../docs/architecture/.generated/public/', import.meta.url);
  const source = readFileSync(new URL('evidence/transactions.html', publicRoot), 'utf8');
  assert.match(source, /createTransactionsService/);
  assert.match(source, /&lt;/);
  assert.match(source, /id="L1"/);
  const commit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
  assert.ok(readFileSync(new URL('evidence/provenance.html', publicRoot), 'utf8').includes(commit));
  for (const file of ['model.c4', 'views.c4']) {
    const model = readFileSync(new URL(`../../docs/architecture/${file}`, import.meta.url), 'utf8');
    for (const match of model.matchAll(/link \.\/(evidence\/[^\s#]+)(?:#[^\s]+)?/g)) {
      assert.ok(existsSync(new URL(match[1], publicRoot)), `Missing local evidence: ${match[1]}`);
    }
  }
});
