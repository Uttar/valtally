import { transformAsync } from '@babel/core';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const { version } = JSON.parse(
  readFileSync(new URL('../../package.json', import.meta.url), 'utf8'),
) as {
  version: string;
};
function sourceCommit(): string | null {
  if (process.env['VALTALLY_APP_COMMIT']) return process.env['VALTALLY_APP_COMMIT'];
  if (!existsSync(new URL('../../.git', import.meta.url))) return null;
  try {
    return execFileSync('git', ['rev-parse', 'HEAD'], {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    // Source archives and isolated build containers may have no usable Git metadata.
    return null;
  }
}
const commit = sourceCommit();
if (commit !== null && !/^[a-f0-9]{7,40}$/.test(commit)) {
  throw new Error('VALTALLY_APP_COMMIT must be a Git commit hash');
}

/**
 * Generates every message identifier from one shared configuration, which is what the
 * internationalization contract requires and what keeps identifiers out of the source.
 * The React plugin transforms through oxc and exposes no Babel hook, so the FormatJS
 * transform runs as its own pass over this application's sources — and only those.
 */
function formatjsIdentifiers(): Plugin {
  const applies = /\/apps\/web\/src\/(?!api\/generated\/).*\.tsx?$/;
  return {
    name: 'valtally:formatjs-identifiers',
    enforce: 'pre',
    async transform(code, id) {
      // Inline formatMessage descriptors need IDs even without a defineMessages call.
      if (!applies.test(id)) {
        return null;
      }
      const result = await transformAsync(code, {
        filename: id,
        cwd: fileURLToPath(new URL('.', import.meta.url)),
        babelrc: false,
        configFile: false,
        // Output lines match input lines, so a stack trace still points at the source
        // and this pass needs no source map of its own.
        generatorOpts: { retainLines: true },
        parserOpts: { plugins: ['typescript', 'jsx'] },
        plugins: [['formatjs', { idInterpolationPattern: '[sha512:contenthash:base64:6]' }]],
      });
      return result?.code == null ? null : { code: result.code };
    },
  };
}

export default defineConfig({
  define: { __VALTALLY_BUILD__: JSON.stringify({ version, commit }) },
  plugins: [
    formatjsIdentifiers(),
    react(),
    {
      name: 'valtally:font-licenses',
      generateBundle() {
        for (const name of ['inter-OFL.txt', 'onest-OFL.txt']) {
          this.emitFile({
            type: 'asset',
            fileName: `licenses/${name}`,
            source: readFileSync(new URL(`./src/styles/fonts/${name}`, import.meta.url)),
          });
        }
      },
    },
  ],
  build: {
    // The module-preload polyfill is the only inline script Vite would emit. Without
    // it the shipped Content-Security-Policy needs no inline allowance at all.
    modulePreload: { polyfill: false },
    sourcemap: false,
  },
});
