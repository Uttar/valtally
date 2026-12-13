import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { stripTypeScriptTypes } from 'node:module';
import { resolve, join } from 'node:path';
import { pathToFileURL } from 'node:url';

// Only committed, allowlisted engineering files enter this artifact. No working-tree
// directories, dotenv files, operator state, dependencies or financial data are read.
const root = resolve(import.meta.dirname, '..');
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' });
const commit = git('rev-parse', 'HEAD').trim();
const source = (path) => git('show', `${commit}:${path}`);
const version = `${JSON.parse(source('package.json')).version}-core.${commit}`;
const destination = resolve(process.argv[2] ?? join(root, 'dist/artifacts'));
await mkdir(destination, { recursive: true });
const staging = await mkdtemp(join(destination, '.product-artifacts-'));
const packageRoot = join(staging, 'package');
async function put(path, content) {
  const file = join(packageRoot, path);
  await mkdir(resolve(file, '..'), { recursive: true });
  await writeFile(file, content);
}
try {
  const exports = { './package.json': './package.json', './favicon.svg': './favicon.svg' };
  for (const name of [
    'identity-provider',
    'billing-provider',
    'operator-directory',
    'integration-settings',
    'plugin-manifest',
  ]) {
    await put(`${name}.d.ts`, source(`apps/server/${name}.d.ts`));
    exports[`./${name}`] = { types: `./${name}.d.ts` };
  }
  await put('plugin-browser.d.ts', source('apps/web/src/plugins/sdk.ts'));
  exports['./plugin-browser'] = { types: './plugin-browser.d.ts' };
  await put('package.json', JSON.stringify({ type: 'module' }));
  for (const name of ['operations', 'financial-catalog'])
    await put(`${name}.js`, stripTypeScriptTypes(source(`apps/server/src/mcp/${name}.ts`)));
  await put(
    'setup-compatibility.js',
    stripTypeScriptTypes(source('apps/server/src/mcp/setup-compatibility.ts')),
  );
  for (const [name, path] of [
    ['mcp-skill', 'apps/server/src/mcp/skill.ts'],
    ['appearance', 'apps/web/src/appearance/definitions.ts'],
  ]) {
    await put(`${name}.js`, stripTypeScriptTypes(source(path)));
    exports[`./${name}`] = `./${name}.js`;
  }
  const { MCP_IMPORT_ASSET_PATHS } = await import(
    pathToFileURL(join(packageRoot, 'mcp-skill.js')).href
  );
  const assets = Object.fromEntries(
    MCP_IMPORT_ASSET_PATHS.map((path) => [
      path,
      source(`apps/agent/${path.endsWith('.md') ? '.agent' : 'src'}/valtally/${path}`),
    ]),
  );
  await put('mcp-assets.js', `export const mcpAssets = ${JSON.stringify(assets)};\n`);
  exports['./mcp-assets'] = './mcp-assets.js';
  await put('favicon.svg', source('apps/web/public/favicon.svg'));
  // A committed, immutable frontend source distribution is the build-time extension API.
  // Copy binary assets as bytes; never decode icons through the text source helper.
  const webExact = new Set([
    'LICENSE',
    'package.json',
    'pnpm-lock.yaml',
    'pnpm-workspace.yaml',
    '.npmrc',
    '.pnpmfile.mjs',
    'tsconfig.base.json',
    'apps/web/package.json',
    'apps/web/index.html',
    'apps/web/vite.config.ts',
  ]);
  const webPaths = git('ls-tree', '-r', '--name-only', commit)
    .trim()
    .split('\n')
    .filter(
      (path) =>
        webExact.has(path) ||
        path.startsWith('apps/web/public/') ||
        (path.startsWith('apps/web/src/') && !/\.test\.tsx?$/.test(path)) ||
        /^locales\/(web|compiled)\/(en|ru|fr|en-XA|en-XB)\.json$/.test(path),
    );
  for (const path of webPaths) {
    const mode = git('ls-tree', commit, '--', path).split(' ')[0];
    if (!['100644', '100755'].includes(mode)) throw new Error(`Unsupported web input: ${path}`);
    await put(
      `web/${path}`,
      execFileSync('git', ['show', `${commit}:${path}`], {
        cwd: root,
        maxBuffer: 32 * 1024 * 1024,
      }),
    );
  }
  const webTsconfig = JSON.parse(source('apps/web/tsconfig.json'));
  webTsconfig.include = ['src', 'vite.config.ts'];
  await put('web/apps/web/tsconfig.json', JSON.stringify(webTsconfig, null, 2) + '\n');
  exports['./web/package.json'] = './web/package.json';

  // Preserve the public deployment layout; SaaS overlays disable source builds.
  const paths = git(
    'ls-tree',
    '-r',
    '--name-only',
    commit,
    '--',
    'compose.configured.yaml',
    'docker/postgres',
    'docs/operations/configuration.md',
    'docs/engineering/ledger-read-projections.md',
    'tools/demo',
  )
    .trim()
    .split('\n');
  for (const path of paths) {
    await put(`deployment/${path}`, source(path));
    if (git('ls-tree', commit, '--', path).startsWith('100755 '))
      await chmod(join(packageRoot, 'deployment', path), 0o755);
  }
  await put(
    'package.json',
    JSON.stringify(
      {
        name: '@valtally/product-artifacts',
        version,
        private: true,
        type: 'module',
        exports,
        valtally: { sourceCommit: commit, adapterApiVersion: 1, frontendCompositionApiVersion: 1 },
      },
      null,
      2,
    ) + '\n',
  );
  const filename = `valtally-product-artifacts-${commit}.tgz`;
  const archive = join(destination, filename);
  execFileSync('tar', [
    '--sort=name',
    '--mtime=@0',
    '--owner=0',
    '--group=0',
    '--numeric-owner',
    '-czf',
    archive,
    '-C',
    staging,
    'package',
  ]);
  const sha256 = createHash('sha256')
    .update(await readFile(archive))
    .digest('hex');
  console.log(JSON.stringify({ filename, sourceCommit: commit, version, sha256 }));
} finally {
  await rm(staging, { recursive: true, force: true });
}
