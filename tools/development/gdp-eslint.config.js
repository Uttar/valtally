import gdp from '@gdp-ts/core/lint/eslint';
import parser from '@typescript-eslint/parser';
import { gdpPilotFiles } from '../../gdp-pilot-files.js';

// Optional source audit, independent of product lint and smoke qualification.
// Resolve source paths from ESLint's working directory so the same config can
// inspect a separately selected repository without importing its implementation.
export default [
  {
    ignores: [
      '**/node_modules/**',
      '**/dist/**',
      '**/vendor/**',
      '**/.codegraph*/**',
      '**/.bb/**',
      '**/.pnpm-store/**',
      '**/.container-home/**',
      'apps/web/src/api/generated/**',
      'docs/architecture/.generated/**',
    ],
  },
  {
    files: ['**/*.{ts,tsx,mts,cts}'],
    languageOptions: { parser },
  },
  ...gdp({ strict: process.env.GDP_TS_STRICT === '1' }),
  ...gdp({ strict: true, files: gdpPilotFiles }),
];
