import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { URL } from 'node:url';
import { test } from 'node:test';
import { resetAtlasOutputs } from './owned-output.js';

test('owned atlas trees discard stale files in generated evidence and final site', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'valtally-atlas-safety-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  resetAtlasOutputs(root);
  for (const path of ['docs/architecture/.generated/stale.html', 'dist/architecture/stale.html'])
    writeFileSync(join(root, path), 'obsolete');
  resetAtlasOutputs(root);
  assert.equal(existsSync(join(root, 'docs/architecture/.generated/stale.html')), false);
  assert.equal(existsSync(join(root, 'dist/architecture/stale.html')), false);
});

test('cleanup rejects unowned trees and symlinks without touching their targets', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'valtally-atlas-safety-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'dist/architecture'), { recursive: true });
  writeFileSync(join(root, 'dist/architecture/keep.txt'), 'keep');
  assert.throws(() => resetAtlasOutputs(root), /unowned/);
  assert.equal(readFileSync(join(root, 'dist/architecture/keep.txt'), 'utf8'), 'keep');
  rmSync(join(root, 'dist'), { recursive: true });
  resetAtlasOutputs(root);
  writeFileSync(join(root, 'outside.txt'), 'untouched');
  symlinkSync(join(root, 'outside.txt'), join(root, 'dist/architecture/link'));
  assert.throws(() => resetAtlasOutputs(root), /symlink/);
  assert.equal(readFileSync(join(root, 'outside.txt'), 'utf8'), 'untouched');
  rmSync(join(root, 'dist'), { recursive: true });
  mkdirSync(join(root, 'outside'));
  symlinkSync(join(root, 'outside'), join(root, 'dist'));
  assert.throws(() => resetAtlasOutputs(root), /symlink/);
});

for (const mainPresent of [false, true]) {
  test(`missing local CodeGraph bundle fails without fallback (main package present: ${mainPresent})`, (t) => {
    const root = mkdtempSync(join(tmpdir(), 'valtally-codegraph-safety-'));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    mkdirSync(join(root, 'tools/development'), { recursive: true });
    const cache = join(root, `home/.codegraph/bundles/${process.platform}-${process.arch}-1.6.3`);
    mkdirSync(join(cache, 'bin'), { recursive: true });
    writeFileSync(join(cache, 'keep'), 'untouched');
    writeFileSync(join(cache, 'bin/codegraph'), '#!/bin/sh\nexit 42\n', { mode: 0o755 });
    if (mainPresent) {
      const main = join(root, 'tools/development/node_modules/@colbymchenry/codegraph');
      mkdirSync(main, { recursive: true });
      writeFileSync(
        join(main, 'package.json'),
        JSON.stringify({ name: '@colbymchenry/codegraph', version: '1.6.3' }),
      );
    }
    copyFileSync(
      new URL('./codegraph.js', import.meta.url),
      join(root, 'tools/development/codegraph.mjs'),
    );
    const result = spawnSync(
      process.execPath,
      [join(root, 'tools/development/codegraph.mjs'), 'status'],
      {
        encoding: 'utf8',
        env: { ...process.env, HOME: join(root, 'home') },
      },
    );
    assert.equal(result.status, 1);
    assert.match(result.stderr, /local.*bundle|local.*installation/);
    assert.equal(readFileSync(join(cache, 'keep'), 'utf8'), 'untouched');
    assert.equal(existsSync(join(root, '.codegraph')), false);
  });
}
