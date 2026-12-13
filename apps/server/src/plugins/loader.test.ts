import { mkdtemp, writeFile, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { loadLocalPlugins, validateManifest } from './loader.js';
const manifest = {
  id: 'synthetic',
  name: 'Synthetic',
  description: '',
  version: '1.0.0',
  sdkVersion: 1,
  defaultEnabled: true,
};
it('loads only explicit local packages with compatible unique manifests and confined entries', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'valtally-plugin-'));
  try {
    await writeFile(
      join(directory, 'package.json'),
      JSON.stringify({
        type: 'module',
        valtally: { ...manifest, server: './server.js', app: './app.js' },
      }),
    );
    await writeFile(join(directory, 'server.js'), 'export default function setup() {}');
    await writeFile(join(directory, 'app.js'), 'export function mount() {return () => {}}');
    const loaded = await loadLocalPlugins(JSON.stringify([directory]), []);
    expect(loaded[0]?.manifest).toEqual(manifest);
    expect(loaded[0]?.source).toBe('local');
    expect(loaded[0]?.app).toContain('mount');
    await expect(loadLocalPlugins(JSON.stringify([directory]), ['synthetic'])).rejects.toThrow(
      'duplicate_plugin_id',
    );
    await expect(loadLocalPlugins(JSON.stringify([directory, directory]), [])).rejects.toThrow(
      'duplicate_plugin_id',
    );
    await rm(join(directory, 'app.js'));
    await symlink('/etc/hosts', join(directory, 'app.js'));
    await expect(loadLocalPlugins(JSON.stringify([directory]), [])).rejects.toThrow(
      'invalid_plugin_entry',
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
it('rejects incompatible SDK versions and invalid identities rather than guessing', () => {
  expect(() => validateManifest({ ...manifest, sdkVersion: 2 })).toThrow('invalid_plugin_manifest');
  expect(() => validateManifest({ ...manifest, id: '../reports' })).toThrow(
    'invalid_plugin_manifest',
  );
});
