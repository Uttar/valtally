/**
 * Emits the committed OpenAPI document from the server's own route definitions.
 *
 * It runs against the compiled artifact rather than the sources, so the document
 * describes exactly the code a deployment runs. Nothing here decides what the contract
 * says: every path, schema, and status comes from the route registrations themselves,
 * which is what makes drift a byte comparison rather than a review opinion.
 *
 * Usage: node apps/server/scripts/emit-openapi.js <output-path>
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

import swagger from '@fastify/swagger';
import Fastify from 'fastify';

import { createPreferencesService } from '../dist/access/preferences.js';
import { createAccessService } from '../dist/access/service.js';
import { createSpacesService } from '../dist/access/spaces.js';
import { createAssetsService } from '../dist/assets/service.js';
import { createRuntimeDatabase } from '../dist/database.js';
import { apiRoutes } from '../dist/http/api.js';
import { SESSION_COOKIE } from '../dist/http/cookies.js';
import { API_PREFIX } from '../dist/http/server.js';

const output = process.argv[2];
if (output === undefined) {
  process.stderr.write('usage: node apps/server/scripts/emit-openapi.js <output-path>\n');
  process.exit(2);
}

// Registering routes reads their schemas and never calls a handler, so this pool is
// constructed and closed without a connection ever being opened.
const database = createRuntimeDatabase('postgresql://contract:contract@127.0.0.1:1/valtally', {
  error: () => undefined,
});

const app = Fastify();
await app.register(swagger, {
  openapi: {
    openapi: '3.1.0',
    info: {
      title: 'Valtally',
      version: 'v1',
      description:
        'Self-hosted personal finance instance. Changes within v1 are backwards-compatible; a breaking change requires a new major version.',
    },
    tags: [
      { name: 'billing', description: 'Optional account subscriptions and signed billing events.' },
      {
        name: 'operator',
        description:
          'Hosted operator monitoring and account/plugin access management; browser authority only.',
      },
      {
        name: 'configuration',
        description:
          'Household people and optional transaction field definitions; no login authority.',
      },
      {
        name: 'imports',
        description:
          'Bounded zero-effect import staging. Reads require imports:read; modifications require imports:stage.',
      },
      { name: 'debts', description: 'Counterparty debts, principal and repayments.' },
      { name: 'calendar', description: 'Scheduled payments and explicit occurrence resolution.' },
      { name: 'budgets', description: 'Monthly expense limits, income targets and actuals.' },
      { name: 'bank connections', description: 'Owner-managed bank credentials and connections.' },
      { name: 'bank history', description: 'Staged bank history with explicit import decisions.' },
      {
        name: 'crypto connections',
        description: 'Owner-managed crypto connections and portfolio reads.',
      },
      { name: 'feedback', description: 'Optional user-submitted feedback email.' },
      { name: 'setup', description: 'One-time instance bootstrap.' },
      { name: 'authentication', description: 'Browser session lifecycle.' },
      { name: 'preferences', description: 'Per-account interface preferences.' },
      { name: 'spaces', description: "The instance's financial space and its settings." },
      {
        name: 'assets',
        description: 'Asset identity and owner-controlled display labels; no implicit valuation.',
      },
      {
        name: 'property',
        description: 'Individually valued possessions and their dated estimates.',
      },
      { name: 'accounts', description: 'Exact Ledger-owned account configuration.' },
      { name: 'categories', description: 'Reusable flat Ledger-owned categories.' },
      { name: 'transactions', description: 'Exact current Ledger transaction activity.' },
      {
        name: 'personal access tokens',
        description: 'Owner-managed, space-bound automation credentials.',
      },
    ],
    components: {
      securitySchemes: {
        sessionCookie: {
          type: 'apiKey',
          in: 'cookie',
          name: SESSION_COOKIE,
          description: 'The owner browser session cookie.',
        },
        personalAccessToken: {
          type: 'http',
          scheme: 'bearer',
          bearerFormat: 'Valtally PAT',
          description:
            'A space-bound personal access token. Each operation description states its required PAT scopes.',
        },
      },
    },
  },
  // Shared schemas become components named after their own identifier rather than the
  // generator's positional default, so the contract and the client it produces stay
  // readable and a reordering cannot rename a public type.
  refResolver: {
    buildLocalReference: (schema, _baseUri, _fragment, index) =>
      typeof schema.$id === 'string' ? schema.$id : `schema-${String(index)}`,
  },
});
const assets = createAssetsService();
await app.register(apiRoutes, {
  prefix: API_PREFIX,
  access: createAccessService({ db: database.db, setupSecretPath: '/nonexistent' }),
  spaces: createSpacesService({ db: database.db, assets }),
  preferences: createPreferencesService(database.db),
});
await app.ready();

await mkdir(dirname(output), { recursive: true });
await writeFile(output, `${JSON.stringify(app.swagger(), null, 2)}\n`, 'utf8');

await app.close();
await database.close();
