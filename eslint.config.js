import js from '@eslint/js';
import formatjs from 'eslint-plugin-formatjs';
import tseslint from 'typescript-eslint';
import gdp from '@gdp-ts/core/lint/eslint';
import { gdpPilotFiles } from './gdp-pilot-files.js';

export default tseslint.config(
  {
    ignores: [
      '**/dist/**',
      '**/node_modules/**',
      '.pnpm-store/**',
      '.container-home/**',
      // Written by its generator and replaced wholesale; lint findings here would be
      // findings against the generator, not against anything anyone can edit.
      'apps/web/src/api/generated/**',
    ],
  },
  js.configs.recommended,
  tseslint.configs.recommendedTypeChecked,
  {
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
  },
  {
    // The internationalization contract's rules, scoped to the surface that declares
    // messages. The generated client is excluded by the ignore list above, and no server
    // or tooling source declares one, so widening this would only add noise.
    files: ['apps/web/src/**/*.{ts,tsx}'],
    plugins: { formatjs },
    rules: {
      // Visible text belongs in a catalog, not in the markup.
      'formatjs/no-literal-string-in-jsx': 'error',
      // Identifiers are generated from the message by the build transform. A hand-written
      // one is stable only until someone edits it, and extraction would not agree.
      'formatjs/no-id': 'error',
      'formatjs/enforce-default-message': 'error',
      // A translator who cannot read the intent is a translator who will guess.
      'formatjs/enforce-description': 'error',
      'formatjs/enforce-placeholders': 'error',
    },
  },
  {
    files: ['**/*.{js,mjs}'],
    extends: [tseslint.configs.disableTypeChecked],
    // Plain JavaScript here is Node tooling, not browser code.
    languageOptions: { globals: { process: 'readonly', URL: 'readonly', console: 'readonly' } },
  },
  {
    files: ['examples/plugins/*/app.js'],
    languageOptions: { globals: { document: 'readonly' } },
  },
  ...gdp(),
  ...gdp({ strict: true, files: gdpPilotFiles }),
  { files: gdpPilotFiles, linterOptions: { noInlineConfig: true } },
  {
    files: ['apps/server/src/access/proofs/user-is-space-member.ts'],
    // GDP recommends a distinct interface symbol so invariant proof inference is stable.
    rules: {
      '@typescript-eslint/no-empty-object-type': [
        'error',
        { allowWithName: '^UserIsSpaceMember$' },
      ],
    },
  },
);
