import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath, URL } from 'node:url';
import { resetAtlasOutputs } from './owned-output.js';

const root = fileURLToPath(new URL('../../', import.meta.url));
const output = new URL('../../docs/architecture/.generated/public/evidence/', import.meta.url);
// Deliberate source-only allowlist. Never copy the checkout, operator profiles,
// environment, screenshots, data exports or database contents into a served tree.
const sources = {
  'plugin-host': 'apps/server/src/plugins/host.ts',
  'plugin-preferences': 'apps/server/src/access/plugin-preferences.ts',
  'quick-entry': 'apps/web/src/routes/quick-entry.tsx',
  'workspace-ui': 'apps/web/src/routes/journal-workspace.tsx',
  helper: 'apps/agent/src/valtally/scripts/helper.ts',
  http: 'apps/server/src/http/api.ts',
  principal: 'apps/server/src/http/principal.ts',
  'ledger-writer': 'apps/server/src/ledger/writer.ts',
  security: 'apps/server/src/http/security.ts',
  openapi: 'openapi/valtally-v1.json',
  access: 'apps/server/src/access/service.ts',
  assets: 'apps/server/src/assets/service.ts',
  transactions: 'apps/server/src/ledger/transactions.ts',
  'ledger-tests': 'apps/server/test/integration/transactions-ledger.test.ts',
  accounts: 'apps/server/src/ledger/accounts.ts',
  'account-creation': 'apps/server/src/ledger/account-creation.ts',
  'account-membership': 'apps/server/src/access/proofs/user-is-space-member.ts',
  structure: 'apps/server/src/ledger/structure.ts',
  'structure-schema': 'apps/server/migrations/0053_baseline.sql',
  amounts: 'apps/server/src/ledger/opening-amount.ts',
  corrections: 'apps/server/src/ledger/corrections.ts',
  transfers: 'apps/server/src/ledger/transfers.ts',
  'correction-schema': 'apps/server/migrations/0053_baseline.sql',
  journal: 'apps/server/src/ledger/journal.ts',
  workspace: 'apps/server/src/ledger/workspace.ts',
  ingestion: 'apps/server/src/ingestion/application.ts',
  reporting: 'apps/server/src/reporting/overview.ts',
  'report-reads': 'apps/server/src/reporting/journal.ts',
  'period-reports': 'apps/server/src/ledger/reports.ts',
  results: 'apps/server/src/commands/results.ts',
  audit: 'apps/server/src/audit/service.ts',
  outbox: 'apps/server/src/events/outbox.ts',
  tenancy: 'apps/server/src/tenancy.ts',
  schema: 'apps/server/src/database.ts',
  'tenancy-inventory': 'docs/engineering/tenancy-conformance.json',
};
const git = (...args) =>
  execFileSync('git', ['--no-replace-objects', ...args], {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 8 * 1024 * 1024,
  });
const commit = git('rev-parse', 'HEAD').trim();
// Refuse to label old committed evidence as the current implementation.
git('diff', '--exit-code', '--quiet', 'HEAD', '--', ...Object.values(sources));
const escape = (text) =>
  text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
const page = (title, body) =>
  `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'"><title>${escape(title)}</title><style>body{font:16px system-ui;margin:2rem;color:#172b35;background:#f7fafb}a{color:#075985}pre{font:13px/1.6 monospace;white-space:pre-wrap;overflow-wrap:anywhere}pre span:target{background:#fef08a}nav{margin-bottom:1rem}</style><nav><a href="../index.html">Architecture atlas</a> · <a href="provenance.html">Source revision</a></nav><h1>${escape(title)}</h1><p>Source snapshot: <code>${commit}</code></p>${body}</html>`;
resetAtlasOutputs(root);
mkdirSync(output, { recursive: true });
for (const [name, path] of Object.entries(sources)) {
  const source = git('show', `${commit}:${path}`);
  const lines = source
    .split('\n')
    .map((line, index) => `<span id="L${index + 1}">${index + 1}  ${escape(line)}</span>`)
    .join('\n');
  writeFileSync(new URL(`${name}.html`, output), page(path, `<pre>${lines}</pre>`));
}
writeFileSync(
  new URL('provenance.html', output),
  page(
    'Build provenance',
    `<p>The diagrams describe the working-tree model at build time. Evidence is a source-only snapshot of the commit above. Rebuild after architecture changes. This site has no database connection and contains no operator data.</p><ul>${Object.entries(
      sources,
    )
      .map(([name, path]) => `<li><a href="${name}.html">${escape(path)}</a></li>`)
      .join('')}</ul>`,
  ),
);
process.stdout.write(`Atlas evidence: ${Object.keys(sources).length} source files at ${commit}\n`);
