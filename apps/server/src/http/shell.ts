import { readFile, readdir } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { gzipSync } from 'node:zlib';

/**
 * The built application shell, held in memory.
 *
 * The whole shell is read once at startup into a map keyed by request path. Lookup is
 * exact, so no request path is ever joined onto a filesystem path and directory
 * traversal is not a class of bug this server can have.
 */

export interface ShellAsset {
  readonly body: Buffer;
  readonly gzip?: Buffer;
  readonly contentType: string;
  readonly cacheControl: string;
}

export interface Shell {
  readonly index: ShellAsset;
  asset(path: string): ShellAsset | undefined;
}

const CONTENT_TYPES: Readonly<Record<string, string>> = {
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.ico': 'image/x-icon',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.webmanifest': 'application/manifest+json',
  '.woff2': 'font/woff2',
};

/**
 * Everything under `/assets/` carries a content hash in its name, so it can be cached
 * indefinitely. The shell document itself must never be, because it is what points at
 * the current asset names and because it is the entry point to an authenticated
 * application.
 */
function cacheControlFor(path: string): string {
  return path.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-store';
}

async function collect(directory: string, prefix: string): Promise<Map<string, ShellAsset>> {
  const assets = new Map<string, ShellAsset>();
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = `${prefix}/${entry.name}`;
    if (entry.isDirectory()) {
      for (const [nested, asset] of await collect(join(directory, entry.name), path)) {
        assets.set(nested, asset);
      }
      continue;
    }
    const body = await readFile(join(directory, entry.name));
    // Only public build artifacts are compressible. Precompute once, never mix
    // request data, HTML, API responses or session state into this dictionary.
    const gzip =
      /^\/assets\/.+\.(?:m?js|css|svg)$/.test(path) && body.length >= 1024
        ? gzipSync(body, { level: 5 })
        : undefined;
    assets.set(path, {
      body,
      ...(gzip && gzip.length < body.length ? { gzip } : {}),
      contentType: CONTENT_TYPES[extname(entry.name)] ?? 'application/octet-stream',
      cacheControl: cacheControlFor(path),
    });
  }
  return assets;
}

export async function loadShell(directory: string): Promise<Shell> {
  const assets = await collect(directory, '');
  const index = assets.get('/index.html');
  if (index === undefined) {
    // A deployment that cannot serve its own shell is misbuilt, and discovering that
    // at startup is better than discovering it on an operator's first request.
    throw new Error(`the application shell has no index.html: ${directory}`);
  }
  return { index, asset: (path) => assets.get(path) };
}
