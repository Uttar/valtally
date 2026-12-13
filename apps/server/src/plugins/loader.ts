import { readFile, realpath, stat } from 'node:fs/promises';
import { isAbsolute, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { InstalledPlugin, PluginFactory, PluginManifest } from './sdk.js';

import type { PluginSurface } from '../../plugin-manifest.js';

export const pluginSurfaces = [
  'navigation',
  'overview',
  'journal',
  'entry',
  'accounts',
] as const satisfies readonly PluginSurface[];

function validSurfaces(value: unknown): value is readonly PluginSurface[] {
  return (
    Array.isArray(value) &&
    value.length <= pluginSurfaces.length &&
    new Set<unknown>(value).size === value.length &&
    value.every((item: unknown) => pluginSurfaces.some((surface) => surface === item))
  );
}

function labels(value: PluginManifest['translations']) {
  if (value === undefined) return {};
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('invalid_plugin_manifest');
  const translations: NonNullable<PluginManifest['translations']> = {};
  for (const [locale, text] of Object.entries(value)) {
    if (
      (locale !== 'ru' && locale !== 'fr') ||
      !text ||
      typeof text.name !== 'string' ||
      !text.name.trim() ||
      text.name.length > 100 ||
      typeof text.description !== 'string' ||
      text.description.length > 500
    )
      throw new Error('invalid_plugin_manifest');
    translations[locale] = { name: text.name, description: text.description };
  }
  return { translations };
}

export function validateManifest(value: unknown): PluginManifest {
  const m = value as Partial<PluginManifest> | null;
  if (
    !m ||
    typeof m !== 'object' ||
    Array.isArray(m) ||
    typeof m.id !== 'string' ||
    !/^[a-z][a-z0-9-]{0,63}$/.test(m.id ?? '') ||
    typeof m.name !== 'string' ||
    m.name.length < 1 ||
    m.name.length > 100 ||
    typeof m.description !== 'string' ||
    m.description.length > 500 ||
    typeof m.version !== 'string' ||
    m.version.length > 32 ||
    !/^\d+\.\d+\.\d+$/.test(m.version) ||
    m.sdkVersion !== 1 ||
    typeof m.defaultEnabled !== 'boolean' ||
    (m.surfaces !== undefined && !validSurfaces(m.surfaces)) ||
    (m.defaultRequiresPro !== undefined && typeof m.defaultRequiresPro !== 'boolean')
  )
    throw new Error('invalid_plugin_manifest');
  return {
    ...labels(m.translations),
    ...(m.surfaces === undefined ? {} : { surfaces: [...m.surfaces] }),
    id: m.id,
    name: m.name,
    description: m.description,
    version: m.version,
    sdkVersion: 1,
    defaultEnabled: m.defaultEnabled,
    ...(m.defaultRequiresPro === undefined ? {} : { defaultRequiresPro: m.defaultRequiresPro }),
  };
}
async function entry(root: string, value: unknown) {
  if (typeof value !== 'string' || !value.startsWith('./')) throw new Error('invalid_plugin_entry');
  const path = await realpath(resolve(root, value));
  const rel = relative(root, path);
  if (
    rel.startsWith('..') ||
    isAbsolute(rel) ||
    !path.endsWith('.js') ||
    !(await stat(path)).isFile()
  )
    throw new Error('invalid_plugin_entry');
  return path;
}
/** Operator-only paths. No install/upload/update endpoint and no dependency installation. */
export async function loadLocalPlugins(
  raw: string | undefined,
  reserved: readonly string[],
): Promise<InstalledPlugin[]> {
  if (!raw?.trim()) return [];
  const paths: unknown = JSON.parse(raw);
  if (
    !Array.isArray(paths) ||
    paths.length > 32 ||
    paths.some((p) => typeof p !== 'string' || !isAbsolute(p))
  )
    throw new Error('invalid_plugin_paths');
  const ids = new Set(reserved);
  const candidates = [];
  // Validate every manifest and reserved identity before executing any package.
  for (const directory of paths as string[]) {
    const root = await realpath(directory);
    const metadata = JSON.parse(await readFile(resolve(root, 'package.json'), 'utf8')) as {
      valtally?: Record<string, unknown>;
    };
    const manifest = validateManifest(metadata.valtally);
    if (ids.has(manifest.id)) throw new Error('duplicate_plugin_id');
    ids.add(manifest.id);
    const server =
      metadata.valtally!['server'] === undefined
        ? undefined
        : await entry(root, metadata.valtally!['server']);
    const appPath =
      metadata.valtally!['app'] === undefined
        ? undefined
        : await entry(root, metadata.valtally!['app']);
    if (!appPath && (!server || manifest.surfaces?.length)) throw new Error('invalid_plugin_entry');
    if (appPath && (await stat(appPath)).size > 2 * 1024 * 1024)
      throw new Error('plugin_app_too_large');
    candidates.push({
      manifest,
      server,
      app: appPath ? await readFile(appPath, 'utf8') : undefined,
    });
  }
  const plugins: InstalledPlugin[] = [];
  for (const candidate of candidates) {
    let setup: PluginFactory = () => {};
    if (candidate.server) {
      const module = (await import(pathToFileURL(candidate.server).href)) as {
        default?: PluginFactory;
      };
      if (typeof module.default !== 'function') throw new Error('invalid_plugin_factory');
      setup = module.default;
    }
    plugins.push({
      manifest: candidate.manifest,
      source: 'local',
      setup,
      ...(candidate.app === undefined ? {} : { app: candidate.app }),
    });
  }
  return plugins;
}
