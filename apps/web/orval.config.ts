import { defineConfig } from 'orval';

/**
 * Generates the API client from the committed contract. The paths are overridable so
 * the verification entry point can regenerate into a scratch location and compare,
 * without a developer ever needing a second configuration.
 */
export default defineConfig({
  valtally: {
    input: { target: process.env['VALTALLY_OPENAPI'] ?? '../../openapi/valtally-v1.json' },
    output: {
      target: process.env['VALTALLY_CLIENT'] ?? 'src/api/generated/valtally.ts',
      client: 'react-query',
      httpClient: 'fetch',
      // Header parameters are part of an operation here, not an afterthought: the
      // preconditions the contract requires have to be typed arguments of the call, so a
      // mutation cannot be made without stating one.
      headers: true,
      override: {
        mutator: { path: 'src/api/http.ts', name: 'valtallyFetch' },
      },
    },
    hooks: { afterAllFilesWrite: 'prettier --write' },
  },
});
