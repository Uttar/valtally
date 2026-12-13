import { spawnSync } from 'node:child_process';
import { readFileSync, realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import { sep } from 'node:path';
import { fileURLToPath, URL } from 'node:url';

// Bypass the upstream npm self-healing shim: it can download, reuse and prune
// global cached bundles even with telemetry disabled. Only this install may run.
try {
  const require = createRequire(import.meta.url);
  const manifestPath = require.resolve('./node_modules/@colbymchenry/codegraph/package.json');
  const localRequire = createRequire(manifestPath);
  const platform = `@colbymchenry/codegraph-${process.platform}-${process.arch}`;
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  const bundle = JSON.parse(readFileSync(localRequire.resolve(`${platform}/package.json`), 'utf8'));
  if (bundle.version !== manifest.version) throw new Error('mismatched local bundle');
  const localModules = realpathSync(new URL('./node_modules', import.meta.url)) + sep;
  const command = localRequire.resolve(
    `${platform}/${process.platform === 'win32' ? 'node.exe' : 'bin/codegraph'}`,
  );
  if (!realpathSync(command).startsWith(localModules)) throw new Error('non-local bundle');
  const args = process.argv.slice(2);
  if (['install', 'uninstall', 'upgrade'].includes(args[0]) || args.length === 0) {
    throw new Error(
      'use explicit navigation commands; global install/uninstall/upgrade are disabled',
    );
  }
  const result = spawnSync(
    command,
    process.platform === 'win32'
      ? [
          '--liftoff-only',
          '--disable-warning=ExperimentalWarning',
          localRequire.resolve(`${platform}/lib/dist/bin/codegraph.js`),
          ...args,
        ]
      : args,
    {
      cwd: fileURLToPath(new URL('../../', import.meta.url)),
      stdio: 'inherit',
      env: {
        ...process.env,
        DO_NOT_TRACK: '1',
        CODEGRAPH_TELEMETRY: '0',
        CODEGRAPH_NO_UPDATE_CHECK: '1',
        CODEGRAPH_NO_DOWNLOAD: '1',
        CODEGRAPH_DIR: '.codegraph',
        CODEGRAPH_HOST_PPID: String(process.ppid),
      },
    },
  );
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
} catch {
  process.stderr.write(
    'CodeGraph: local bundle/installation unavailable or command refused. Use the documented frozen install and explicit navigation commands; no download or global-cache fallback was attempted.\n',
  );
  process.exitCode = 1;
}
