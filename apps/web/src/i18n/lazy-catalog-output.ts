import { readdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { build } from 'vite';

/** The Rollup-compatible output fields needed to grade catalog reachability. */
export interface OutputGraphChunk {
  readonly fileName: string;
  readonly isEntry: boolean;
  readonly modules: Readonly<Record<string, unknown>>;
  readonly imports: readonly string[];
  readonly dynamicImports: readonly string[];
}

export type CatalogGraphViolation =
  | { readonly kind: 'missing'; readonly catalog: string }
  | { readonly kind: 'eager'; readonly catalog: string }
  | { readonly kind: 'not_dynamic'; readonly catalog: string }
  | { readonly kind: 'not_isolated'; readonly catalog: string };

function transitiveStaticFiles(
  chunks: ReadonlyMap<string, OutputGraphChunk>,
  entries: readonly OutputGraphChunk[],
): ReadonlySet<string> {
  const reached = new Set(entries.map((entry) => entry.fileName));
  const pending = [...reached];
  for (const fileName of pending) {
    const chunk = chunks.get(fileName);
    if (chunk === undefined) {
      continue;
    }
    for (const imported of chunk.imports) {
      if (chunks.has(imported) && !reached.has(imported)) {
        reached.add(imported);
        pending.push(imported);
      }
    }
  }
  return reached;
}

interface DynamicLoadClosure {
  readonly root: string;
  readonly files: ReadonlySet<string>;
}

function firstDynamicLoadClosures(
  chunks: ReadonlyMap<string, OutputGraphChunk>,
  entryStaticFiles: ReadonlySet<string>,
): readonly DynamicLoadClosure[] {
  const roots = new Set<string>();
  for (const fileName of entryStaticFiles) {
    const chunk = chunks.get(fileName);
    if (chunk === undefined) {
      continue;
    }
    for (const imported of chunk.dynamicImports) {
      if (chunks.has(imported)) {
        roots.add(imported);
      }
    }
  }
  return [...roots].map((root) => ({
    root,
    files: transitiveStaticFiles(chunks, [chunks.get(root)!]),
  }));
}

function normalizedPath(value: string): string {
  return value.replaceAll('\\', '/');
}

/**
 * Catalog modules must exist in the output, sit outside every entry's static closure,
 * and occupy one isolated first-dynamic-root load closure each.
 */
export function lazyCatalogViolations(
  graph: readonly OutputGraphChunk[],
  expectedCatalogs: readonly string[],
): readonly CatalogGraphViolation[] {
  const chunks = new Map(graph.map((chunk) => [chunk.fileName, chunk]));
  const entries = graph.filter((chunk) => chunk.isEntry);
  const staticFiles = transitiveStaticFiles(chunks, entries);
  const dynamicLoads = firstDynamicLoadClosures(chunks, staticFiles);

  const placements = expectedCatalogs.map((catalog) => {
    const suffix = normalizedPath(catalog);
    const owners = graph
      .filter((chunk) =>
        Object.keys(chunk.modules).some((moduleId) => normalizedPath(moduleId).endsWith(suffix)),
      )
      .map((chunk) => chunk.fileName);
    const roots =
      owners.length === 1
        ? dynamicLoads.filter((load) => load.files.has(owners[0]!)).map((load) => load.root)
        : [];
    return { catalog, owners, roots };
  });

  const catalogsPerRoot = new Map<string, number>();
  for (const placement of placements) {
    if (placement.owners.length === 1 && placement.roots.length === 1) {
      const root = placement.roots[0]!;
      catalogsPerRoot.set(root, (catalogsPerRoot.get(root) ?? 0) + 1);
    }
  }

  return placements.flatMap<CatalogGraphViolation>(({ catalog, owners, roots }) => {
    if (owners.length === 0) {
      return [{ kind: 'missing', catalog }];
    }
    if (owners.length !== 1) {
      return [{ kind: 'not_isolated', catalog }];
    }
    if (staticFiles.has(owners[0]!)) {
      return [{ kind: 'eager', catalog }];
    }
    if (roots.length === 0) {
      return [{ kind: 'not_dynamic', catalog }];
    }
    if (roots.length !== 1 || (catalogsPerRoot.get(roots[0]!) ?? 0) > 1) {
      return [{ kind: 'not_isolated', catalog }];
    }
    return [];
  });
}

interface UnknownBuildOutput {
  readonly output: readonly unknown[];
  free?(): void;
}

interface UnknownOutputChunk {
  readonly type: 'chunk';
  readonly fileName: string;
  readonly isEntry: boolean;
  readonly modules: Readonly<Record<string, unknown>>;
  readonly imports: readonly string[];
  readonly dynamicImports: readonly string[];
}

function isBuildOutput(value: unknown): value is UnknownBuildOutput {
  return (
    typeof value === 'object' &&
    value !== null &&
    Array.isArray((value as { readonly output?: unknown }).output)
  );
}

function isOutputChunk(value: unknown): value is UnknownOutputChunk {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const candidate = value as Partial<UnknownOutputChunk>;
  return (
    candidate.type === 'chunk' &&
    typeof candidate.fileName === 'string' &&
    typeof candidate.isEntry === 'boolean' &&
    typeof candidate.modules === 'object' &&
    candidate.modules !== null &&
    Array.isArray(candidate.imports) &&
    Array.isArray(candidate.dynamicImports)
  );
}

const WEB_ROOT = fileURLToPath(new URL('../..', import.meta.url));
const COMPILED_CATALOGS = resolve(WEB_ROOT, '../../locales/compiled');

async function expectedCompiledCatalogs(): Promise<readonly string[]> {
  const entries = await readdir(COMPILED_CATALOGS, { withFileTypes: true });
  return entries
    .filter((entry) => entry.isFile() && entry.name.endsWith('.json'))
    .map((entry) => `/locales/compiled/${entry.name}`)
    .sort();
}

async function productionOutputGraph(): Promise<readonly OutputGraphChunk[]> {
  const priorWorkingDirectory = process.cwd();
  let built: Awaited<ReturnType<typeof build>>;
  try {
    // Babel resolves the named FormatJS transform from this package, just as `vite build`
    // does when the workspace script runs it.
    process.chdir(WEB_ROOT);
    built = await build({
      root: WEB_ROOT,
      configFile: resolve(WEB_ROOT, 'vite.config.ts'),
      mode: 'production',
      logLevel: 'silent',
      build: { write: false },
    });
  } finally {
    process.chdir(priorWorkingDirectory);
  }

  const candidates: readonly unknown[] = Array.isArray(built) ? built : [built];
  const outputs = candidates.filter(isBuildOutput);
  if (outputs.length !== candidates.length) {
    throw new Error('the production Vite build did not return an output graph');
  }

  try {
    return outputs.flatMap((output) =>
      output.output.filter(isOutputChunk).map((chunk) => ({
        fileName: chunk.fileName,
        isEntry: chunk.isEntry,
        modules: Object.fromEntries(Object.keys(chunk.modules).map((id) => [id, null])),
        imports: [...chunk.imports],
        dynamicImports: [...chunk.dynamicImports],
      })),
    );
  } finally {
    for (const output of outputs) {
      output.free?.();
    }
  }
}

export async function assertProductionCatalogsAreLazy(): Promise<void> {
  const catalogs = await expectedCompiledCatalogs();
  const violations = lazyCatalogViolations(await productionOutputGraph(), catalogs);
  if (violations.length > 0) {
    const detail = violations
      .map((violation) => `${violation.catalog}: ${violation.kind}`)
      .join(', ');
    throw new Error(`compiled catalogs are not lazy in the production output graph: ${detail}`);
  }
}

const invoked = process.argv[1];
if (invoked !== undefined && pathToFileURL(resolve(invoked)).href === import.meta.url) {
  await assertProductionCatalogsAreLazy();
}
