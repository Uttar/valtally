import assert from 'node:assert/strict';
import { cp, mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import test from 'node:test';
import ts from 'typescript';

const ROOT = process.cwd();
const CHECKER = path.join(ROOT, 'scripts/verify-tenancy-conformance.js');
const REGISTRY = 'docs/engineering/tenancy-conformance.json';
const COMPOSE = {
  services: { app: { command: ['serve'] }, migrate: { command: ['migrate'] }, postgres: {} },
};

async function fixture() {
  const root = await mkdtemp(path.join(tmpdir(), 'valtally-tenancy-'));
  for (const directory of ['apps/agent', 'apps/server', 'apps/web', 'docker', 'docs/engineering']) {
    await mkdir(path.join(root, directory), { recursive: true });
  }
  await cp(path.join(ROOT, 'apps/server/src'), path.join(root, 'apps/server/src'), {
    recursive: true,
  });
  await cp(path.join(ROOT, 'apps/agent/src'), path.join(root, 'apps/agent/src'), {
    recursive: true,
  });
  await cp(path.join(ROOT, 'apps/web/src'), path.join(root, 'apps/web/src'), { recursive: true });
  for (const file of [
    'package.json',
    'pnpm-workspace.yaml',
    'apps/server/package.json',
    'apps/agent/package.json',
    'apps/web/package.json',
    'docker/Dockerfile',
    'docs/engineering/tenancy-conformance.md',
    REGISTRY,
  ]) {
    await cp(path.join(ROOT, file), path.join(root, file));
  }
  return root;
}

async function json(root, file, change) {
  const target = path.join(root, file);
  const value = JSON.parse(await readFile(target, 'utf8'));
  const before = JSON.stringify(value);
  change(value);
  const after = JSON.stringify(value);
  assert.notEqual(after, before, `mutation did not change ${file}`);
  await writeFile(target, `${JSON.stringify(value, null, 2)}\n`);
}

async function appendHumanConsumer(root, table, consumer) {
  const target = path.join(root, 'docs/engineering/tenancy-conformance.md');
  const contents = await readFile(target, 'utf8');
  let matches = 0;
  const updated = contents
    .split('\n')
    .map((line) => {
      if (!line.startsWith(`| \`${table}\` | `)) return line;
      matches++;
      const cells = line.split('|');
      assert.equal(cells.length, 12, 'unexpected table record shape');
      cells[6] = `${cells[6].trimEnd()}; ${consumer} `;
      return cells.join('|');
    })
    .join('\n');
  assert.equal(matches, 1, `expected one human record for ${table}`);
  await writeFile(target, updated);
}

async function replaceRequired(root, file, before, after) {
  const target = path.join(root, file);
  const contents = await readFile(target, 'utf8');
  assert.ok(contents.includes(before), `fixture text is missing in ${file}`);
  assert.notEqual(after, before, `replacement did not change ${file}`);
  await writeFile(target, contents.replace(before, after));
}

function assertRejected(result, name, diagnostic) {
  assert.equal(result.status, 1, `wrong status for ${name}: ${result.stdout}${result.stderr}`);
  assert.equal(result.stdout, '', `unexpected stdout for ${name}`);
  assert.match(result.stderr, /^verify: [^\n]+\n$/u, `noncanonical diagnostic for ${name}`);
  assert.ok(result.stderr.includes(diagnostic), `wrong rejection for ${name}: ${result.stderr}`);
}

async function repinReviewedQuery(root, relative = 'ledger/workspace.ts', name = 'readSummary') {
  const source = await readFile(path.join(root, 'apps/server/src', relative), 'utf8');
  const file = ts.createSourceFile('workspace.ts', source, ts.ScriptTarget.Latest, true);
  const declaration = file.statements.find(
    (node) => ts.isFunctionDeclaration(node) && node.name?.text === name,
  );
  assert.ok(declaration);
  const digest = createHash('sha256').update(declaration.getText(file)).digest('hex');
  await json(root, REGISTRY, (value) => {
    value.queryOwners = value.queryOwners.map((entry) =>
      entry.startsWith(`${relative}#${name}|`) ? `${relative}#${name}|${digest}` : entry,
    );
  });
}

test('the unchanged conformance fixture passes before mutation grading', async () => {
  const root = await fixture();
  try {
    const result = spawnSync(process.execPath, [CHECKER], {
      cwd: root,
      encoding: 'utf8',
      env: {
        ...process.env,
        VALTALLY_COMPOSE_MODEL: JSON.stringify(COMPOSE),
      },
    });
    assert.deepEqual(
      { status: result.status, stdout: result.stdout, stderr: result.stderr },
      { status: 0, stdout: '', stderr: '' },
      'unchanged fixture rejected',
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

const mutations = [
  [
    'unauthorized setup retry scheduler',
    async (root) => {
      const file = path.join(root, 'apps/server/src/access/setup-authority.ts');
      await writeFile(
        file,
        `${await readFile(file, 'utf8')}\nfunction duplicate(retryMilliseconds: number) { const attempt = () => undefined; setTimeout(() => void attempt(), retryMilliseconds); }\n`,
      );
    },
  ],
  [
    'package process',
    (root) =>
      json(root, 'apps/server/package.json', (value) => {
        value.scripts.dispatch = 'node dist/dispatch.js';
      }),
  ],
  [
    'Docker process',
    async (root) => {
      const file = path.join(root, 'docker/Dockerfile');
      await writeFile(file, `${await readFile(file, 'utf8')}\nCMD ["dispatch"]\n`);
    },
  ],
  [
    'Compose process',
    async (_root, state) => {
      assert.equal(state.compose.services.dispatch, undefined, 'dispatch service already exists');
      state.compose.services.dispatch = { command: ['dispatch'] };
    },
  ],
  [
    'human module cell drift',
    (root) =>
      replaceRequired(
        root,
        'docs/engineering/tenancy-conformance.md',
        '| `users` | Spaces & Access | `actor-runtime` |',
        '| `users` | Assets & Valuation | `actor-runtime` |',
      ),
  ],
  [
    'human profile cell drift',
    (root) =>
      replaceRequired(
        root,
        'docs/engineering/tenancy-conformance.md',
        '| `users` | Spaces & Access | `actor-runtime` |',
        '| `users` | Spaces & Access | `space-owned` |',
      ),
  ],
  [
    'table tuple without a live case',
    (root) =>
      json(root, REGISTRY, (value) => {
        value.tables.synthetic_rows = ['space-owned', 'foundation'];
      }),
  ],
  [
    'consumer family must retire its deferred row',
    async (root) => {
      await writeFile(
        path.join(root, 'apps/server/src/access/report-family.ts'),
        `// tenancy-family: reports
declare const db: any;
export function report() { return db.selectFrom('synthetic_reports').select('id').execute(); }
`,
      );
      await json(root, REGISTRY, (value) => {
        value.tables.synthetic_reports = ['actor-runtime', 'reports', 'catalog-exact'];
        const family = value.consumers[0].split('|').length === 4 ? '|reports' : '';
        value.consumers.push(`synthetic_reports|access/report-family.ts#report|read${family}`);
      });
      await replaceRequired(
        root,
        'docs/engineering/tenancy-conformance.md',
        '<!-- tenancy-registry:tables:end -->',
        '| `synthetic_reports` | Spaces & Access | `actor-runtime` | `reports` | actor-scoped | `access/report-family.ts#report` (read; `reports`) | `not-space-owned` | `not-applicable` | `none` | `catalog-exact` |\n<!-- tenancy-registry:tables:end -->',
      );
    },
  ],
  [
    'blank deferred owner',
    (root) =>
      json(root, REGISTRY, (value) => {
        value.deferred[0] = 'ledger|family-concrete|';
      }),
  ],
  [
    'wrong deferred owner',
    (root) =>
      json(root, REGISTRY, (value) => {
        value.deferred[0] =
          'reconciliation|family-concrete|first worker slice; final cross-space coverage';
      }),
  ],
  [
    'premature positive dispatcher claim retirement',
    (root) =>
      json(root, REGISTRY, (value) => {
        value.deferred = value.deferred.filter(
          (row) => !row.startsWith('positive dispatcher claim metadata grant|'),
        );
      }),
  ],
  [
    'premature handler ownership retirement',
    (root) =>
      json(root, REGISTRY, (value) => {
        value.deferred = value.deferred.filter(
          (row) => !row.startsWith('handler ownership recheck|'),
        );
      }),
  ],
  [
    'duplicate worker path',
    (root) =>
      json(root, REGISTRY, (value) => {
        const worker = 'access/synthetic.ts#start|setImmediate|background jobs|synthetic-case';
        value.workers = {
          count: 2,
          result: 'worker-conformance-evidence',
          entries: [worker, worker],
        };
      }),
  ],
  [
    'worker count mismatch',
    (root) =>
      json(root, REGISTRY, (value) => {
        value.workers.count = value.workers.entries.length + 1;
      }),
  ],
  [
    'worker command without an entry',
    async (root) => {
      await replaceRequired(
        root,
        'apps/server/src/main.ts',
        "  'ledger-prepare',\n] as const",
        "  'ledger-prepare',\n  'dispatch',\n] as const",
      );
      await json(root, REGISTRY, (value) => {
        value.process.commands.push('dispatch|worker');
      });
    },
  ],
  [
    'corrupt no-worker result',
    (root) =>
      json(root, REGISTRY, (value) => {
        value.workers.result = 'no-worker-passed';
      }),
  ],
];

test('the normalized conformance boundary rejects every accepted mutation', async (context) => {
  for (const [name, mutate] of mutations) {
    await context.test(name, async () => {
      const root = await fixture();
      const state = { compose: JSON.parse(JSON.stringify(COMPOSE)) };
      try {
        await mutate(root, state);
        const result = spawnSync(process.execPath, [CHECKER], {
          cwd: root,
          encoding: 'utf8',
          env: { ...process.env, VALTALLY_COMPOSE_MODEL: JSON.stringify(state.compose) },
        });
        const expected = mutationDiagnostics.get(name);
        assert.ok(expected, `missing expected diagnostic for ${name}`);
        assertRejected(result, name, expected);
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    });
  }
});

const falseGreenMutations = [
  [
    'registered foreign table write',
    (root) =>
      json(root, REGISTRY, (value) => {
        const index = value.consumers.indexOf(
          'categories|plugins/budgets/service.ts#listBudgets|read|budgeting',
        );
        assert.notEqual(index, -1);
        value.consumers[index] =
          'categories|plugins/budgets/service.ts#listBudgets|insert|budgeting';
      }),
  ],
  [
    'allocation unregistered relation',
    async (root) => {
      await replaceRequired(
        root,
        'apps/server/src/ledger/projection-contributions.ts',
        ".selectFrom('postings as cp')",
        ".selectFrom('unregistered_postings as cp')",
      );
      await repinReviewedQuery(
        root,
        'ledger/projection-contributions.ts',
        'canonicalReportPostings',
      );
    },
  ],
  [
    'allocation dynamic relation',
    async (root) => {
      await replaceRequired(
        root,
        'apps/server/src/ledger/projection-contributions.ts',
        ".selectFrom('postings as cp')",
        '.selectFrom(dynamicTable)',
      );
      await repinReviewedQuery(
        root,
        'ledger/projection-contributions.ts',
        'canonicalReportPostings',
      );
    },
  ],
  [
    'shadowed CTE callback receiver',
    async (root) => {
      await replaceRequired(
        root,
        'apps/server/src/ledger/projection-contributions.ts',
        ".where((eb) => eb.exists(db.selectFrom('report_postings').select('revision_id')))",
        ".where((db) => db.exists(db.selectFrom('report_postings').select('revision_id')))",
      );
      await repinReviewedQuery(
        root,
        'ledger/projection-contributions.ts',
        'canonicalReportPostings',
      );
    },
  ],
  [
    'debt CTE receiver drift',
    async (root) => {
      await replaceRequired(
        root,
        'apps/server/src/ledger/debt-positions.ts',
        ".innerJoin('debt_revisions as r',",
        ".innerJoin('summary_revisions as r',",
      );
      await repinReviewedQuery(root, 'ledger/debt-positions.ts', 'readDebtPositions');
    },
  ],
  [
    'page CTE receiver drift',
    async (root) => {
      await replaceRequired(
        root,
        'apps/server/src/ledger/journal-page.ts',
        ".innerJoin('page_accounts as account',",
        ".innerJoin('summary_accounts as account',",
      );
      await repinReviewedQuery(root, 'ledger/journal-page.ts', 'readJournalPageRelations');
    },
  ],
  [
    'import CTE receiver drift',
    async (root) => {
      await replaceRequired(
        root,
        'apps/server/src/ledger/import-batch.ts',
        ".innerJoin('match_requests as input',",
        ".innerJoin('summary_accounts as input',",
      );
      await repinReviewedQuery(root, 'ledger/import-batch.ts', 'bankHistoryMatches');
    },
  ],
  [
    'inline join unregistered relation',
    (root) =>
      replaceRequired(
        root,
        'apps/server/src/ledger/current-revisions.ts',
        ".selectFrom('postings')",
        ".selectFrom('unregistered_postings')",
      ),
  ],
  [
    'inline join dynamic relation',
    (root) =>
      replaceRequired(
        root,
        'apps/server/src/ledger/current-revisions.ts',
        ".selectFrom('postings')",
        '.selectFrom(dynamicTable)',
      ),
  ],
  ...[
    ['mutable reviewed query alias', 'const currentPostings = trx', 'let currentPostings = trx'],
    [
      'unknown query alias',
      ".selectFrom('journal_entry_revisions as r')",
      '.selectFrom(unreviewedRevisions)',
    ],
    [
      'reviewed query tenant drift',
      ".where('scoped_account.financial_space_id', '=', financialSpaceId)",
      ".where('scoped_account.financial_space_id', '=', otherSpaceId)",
    ],
    ['reviewed CTE callback drift', 'currentPostings.select(', 'alteredPostings.select('],
    [
      'reviewed journal tenant join drift',
      ".onRef('wallet.financial_space_id', '=', 'account.financial_space_id')",
      ".onRef('wallet.financial_space_id', '=', 'other.financial_space_id')",
    ],
    [
      'hidden physical table in CTE callback',
      'currentPostings.select(',
      "trx.selectFrom('hidden_postings').select(",
    ],
    [
      'CTE name from a separate receiver',
      ".leftJoin('current_postings as p',",
      ".leftJoin('summary_postings as p',",
    ],
  ].map(([name, before, after]) => [
    name,
    async (root) => {
      await replaceRequired(
        root,
        name === 'reviewed journal tenant join drift'
          ? 'apps/server/src/ledger/journal-page.ts'
          : 'apps/server/src/ledger/workspace.ts',
        before,
        after,
      );
      if (name === 'CTE name from a separate receiver') await repinReviewedQuery(root);
      if (name === 'unknown query alias')
        await repinReviewedQuery(root, 'ledger/workspace.ts', 'currentOperations');
    },
  ]),
  [
    'unused reviewed query owner digest',
    (root) =>
      json(root, REGISTRY, (value) => {
        value.queryOwners.push(`ledger/workspace.ts#readSummary|${'0'.repeat(64)}`);
      }),
  ],
  [
    'stale reviewed query owner digest',
    (root) =>
      json(root, REGISTRY, (value) => {
        value.queryOwners[0] = value.queryOwners[0].slice(0, -64) + '0'.repeat(64);
      }),
  ],
  [
    'guarded reader expiry drift',
    (root) =>
      replaceRequired(
        root,
        'apps/server/src/read-connection.ts',
        'if (expired || released)',
        'if (expired && released)',
      ),
  ],
  [
    'runtime plan cache bound drift',
    (root) =>
      replaceRequired(
        root,
        'apps/server/src/runtime-query-pool.ts',
        'cache.size < 128',
        'cache.size < 1024',
      ),
  ],
  [
    'runtime prepared statement substitution',
    (root) =>
      replaceRequired(
        root,
        'apps/server/src/runtime-query-pool.ts',
        'client.query(text)',
        "client.query('select pg_sleep(60)')",
      ),
  ],
  [
    'guarded reader statement substitution',
    (root) =>
      replaceRequired(
        root,
        'apps/server/src/read-connection.ts',
        'reserved.query(text, [...parameters])',
        "reserved.query('select pg_sleep(60)', [])",
      ),
  ],
  [
    'helper join outside the reviewed journal',
    async (root) =>
      writeFile(
        path.join(root, 'apps/server/src/ledger/unreviewed-helper.ts'),
        "// tenancy-family: ledger\ndeclare function userLegs(): unknown;\nexport function readJournal() { return userLegs().leftJoin('wallets', () => true); }\n",
      ),
  ],
  [
    'CTE name outside the reviewed owner',
    (root) =>
      writeFile(
        path.join(root, 'apps/server/src/ledger/unreviewed-cte.ts'),
        `// tenancy-family: ledger
declare const trx: any;
export function read() { return trx.selectFrom('current_postings').selectAll().execute(); }
`,
      ),
  ],
  [
    'detached scalar drift',
    (root) =>
      replaceRequired(
        root,
        'apps/server/src/ledger/budget-actuals.ts',
        'sum(p.quantity)::text',
        '(sum(p.quantity)+1)::text',
      ),
  ],
  [
    'reviewed category ancestor tenant drift',
    (root) =>
      replaceRequired(
        root,
        'apps/server/src/ledger/category-tree.ts',
        'WHERE p.financial_space_id = ${spaceId} AND a.depth < 4',
        'WHERE a.depth < 4',
      ),
  ],
  [
    'reviewed category ancestor bound drift',
    (root) =>
      replaceRequired(
        root,
        'apps/server/src/ledger/category-tree.ts',
        'AND a.depth < 4',
        'AND a.depth < 40',
      ),
  ],
  [
    'bounded timer callback drift',
    (root) =>
      replaceRequired(
        root,
        'apps/web/src/routes/use-quick-entry.tsx',
        '() => setAccountSearchQuery(accountSearch)',
        '() => setAccountSearchQuery("unexpected")',
      ),
  ],
  [
    'bounded timer delay drift',
    (root) =>
      replaceRequired(
        root,
        'apps/web/src/routes/use-quick-entry.tsx',
        'setAccountSearchQuery(accountSearch), 200);',
        'setAccountSearchQuery(accountSearch), 2000);',
      ),
  ],
  [
    'duplicate bounded timer',
    (root) =>
      replaceRequired(
        root,
        'apps/web/src/routes/use-quick-entry.tsx',
        'const timer = setTimeout(() => setAccountSearchQuery(accountSearch), 200);',
        'setTimeout(() => setAccountSearchQuery(accountSearch), 200);\n    const timer = setTimeout(() => setAccountSearchQuery(accountSearch), 200);',
      ),
  ],
  [
    'finite money focus selection guard drift',
    (root) =>
      replaceRequired(
        root,
        'apps/web/src/i18n/money.tsx',
        'inputRef.current !== input || input.ownerDocument.activeElement !== input',
        'false',
      ),
  ],
  [
    'finite bank polling cleanup drift',
    (root) =>
      replaceRequired(
        root,
        'apps/web/src/plugins/enable-banking/history.tsx',
        'return () => clearInterval(timer);',
        'return () => {};',
      ),
  ],
  [
    'finite deletion batch drift',
    (root) =>
      replaceRequired(
        root,
        'apps/server/src/ledger/account-activity-deletion.ts',
        '.limit(200)',
        '.limit(400)',
      ),
  ],
  ...[
    ['integration polling cleanup drift', 'globalThis.clearInterval(timer);', 'void timer;'],
    ['integration polling abort drift', 'controller.abort();', 'void controller;'],
  ].map(([name, before, after]) => [
    name,
    (root) =>
      replaceRequired(root, 'apps/web/src/plugins/server-integrations/view.tsx', before, after),
  ]),
  [
    'journal prefetch page cap drift',
    (root) =>
      replaceRequired(
        root,
        'apps/web/src/routes/use-journal-workspace.tsx',
        'pages: 1,',
        'pages: 3,',
      ),
  ],
  [
    'quick entry debounce delay drift',
    (root) =>
      replaceRequired(
        root,
        'apps/web/src/routes/use-quick-entry.tsx',
        'accountSearch), 200)',
        'accountSearch), 400)',
      ),
  ],
  [
    'finite actor page cap drift',
    (root) =>
      replaceRequired(
        root,
        'apps/server/src/access/background-actors.ts',
        '.limit(50)',
        '.limit(100)',
      ),
  ],
  ...[
    ['import runner polling deadline drift', 'Date.now() + 30000', 'Date.now() + 300000'],
    ['import runner relay deadline drift', 'Date.now() + 120000', 'Date.now() + 1200000'],
    ['import runner polling deadline removal', 'if (Date.now() >= deadline) {', 'if (false) {'],
  ].map(([name, before, after]) => [
    name,
    (root) =>
      replaceRequired(root, 'apps/agent/src/valtally/scripts/import-runner.ts', before, after),
  ]),
  [
    'finite actor cursor drift',
    (root) =>
      replaceRequired(
        root,
        'apps/server/src/access/background-actors.ts',
        "query.where('id', '>', cursor!)",
        "query.where('id', '>=', cursor!)",
      ),
  ],
  [
    'finite bank actor loop drift',
    (root) =>
      replaceRequired(
        root,
        'apps/server/src/ingestion/banking/worker.ts',
        'backgroundActors(db)',
        'unboundedActors(db)',
      ),
  ],
  [
    'finite crypto actor loop drift',
    (root) =>
      replaceRequired(
        root,
        'apps/server/src/ingestion/crypto/worker.ts',
        'backgroundActors(db)',
        'unboundedActors(db)',
      ),
  ],
  [
    'finite calendar actor loop drift',
    (root) =>
      replaceRequired(
        root,
        'apps/server/src/plugins/calendar/worker.ts',
        'backgroundActors(db)',
        'unboundedActors(db)',
      ),
  ],
  [
    'stale finite site digest',
    (root) =>
      json(root, REGISTRY, (value) => {
        const site = value.finiteSites[0];
        value.finiteSites[0] = `${site.slice(0, -1)}${site.endsWith('0') ? '1' : '0'}`;
      }),
  ],
  [
    'finite owner expansion',
    (root) =>
      json(root, REGISTRY, (value) => {
        value.finiteSites.push(`access/synthetic.ts#synthetic|setInterval|${'0'.repeat(64)}`);
      }),
  ],

  [
    'computed dynamic table method',
    async (root) =>
      writeFile(
        path.join(root, 'apps/server/src/access/synthetic-computed.ts'),
        `declare const db: any; declare const method: 'selectFrom';
export function read() { return db[method]('users'); }
`,
      ),
  ],
  [
    'computed literal table method',
    async (root) =>
      writeFile(
        path.join(root, 'apps/server/src/access/synthetic-computed-literal.ts'),
        `declare const db: any;
export function read() { return db['selectFrom']('users'); }
`,
      ),
  ],
  [
    'detached table method',
    async (root) =>
      writeFile(
        path.join(root, 'apps/server/src/access/synthetic-detached-table.ts'),
        `declare const db: any;
export function read() { const select = db.selectFrom; return select('users'); }
`,
      ),
  ],
  [
    'bound table method',
    async (root) =>
      writeFile(
        path.join(root, 'apps/server/src/access/synthetic-bound-table.ts'),
        `declare const db: any;
export function read() { const select = db.selectFrom.bind(db); return select('users'); }
`,
      ),
  ],
  [
    'table method call form',
    async (root) =>
      writeFile(
        path.join(root, 'apps/server/src/access/synthetic-table-call.ts'),
        `declare const db: any;
export function read() { return db.selectFrom.call(db, 'users'); }
`,
      ),
  ],
  [
    'table method apply form',
    async (root) =>
      writeFile(
        path.join(root, 'apps/server/src/access/synthetic-table-apply.ts'),
        `declare const db: any;
export function read() { return db.selectFrom.apply(db, ['users']); }
`,
      ),
  ],
  [
    'executeQuery extraction',
    async (root) =>
      writeFile(
        path.join(root, 'apps/server/src/access/synthetic-execute.ts'),
        `declare const db: any; declare const compiled: any;
export function run() { const execute = db.executeQuery.bind(db); return execute(compiled); }
`,
      ),
  ],
  [
    'object-destructured table method',
    async (root) =>
      writeFile(
        path.join(root, 'apps/server/src/access/synthetic-destructure.ts'),
        `declare const db: any;
export function read() { const { selectFrom } = db; return selectFrom('users'); }
`,
      ),
  ],
  [
    'parameter-destructured table method',
    async (root) =>
      writeFile(
        path.join(root, 'apps/server/src/access/synthetic-parameter-table.ts'),
        `declare const db: any;
export function read({ selectFrom } = db) { return selectFrom('users'); }
`,
      ),
  ],
  [
    'parameter-rest database alias',
    async (root) =>
      writeFile(
        path.join(root, 'apps/server/src/access/synthetic-parameter-rest-database.ts'),
        `declare const db: any; declare const method: 'selectFrom';
export function read({ ...connection } = db) { return connection[method]('synthetic'); }
`,
      ),
  ],
  [
    'aliased Kysely sql import',
    async (root) =>
      writeFile(
        path.join(root, 'apps/server/src/access/synthetic-aliased-sql.ts'),
        "import { sql as query } from 'kysely';\nvoid query;\n",
      ),
  ],
  [
    'executed joined SQL',
    async (root) =>
      writeFile(
        path.join(root, 'apps/server/src/access/synthetic-sql-join.ts'),
        "import { sql } from 'kysely'; declare const db: any;\nexport function read() { return sql`SELECT * FROM users JOIN sessions ON true`.execute(db); }\n",
      ),
  ],
  [
    'executed comma SQL',
    async (root) =>
      writeFile(
        path.join(root, 'apps/server/src/access/synthetic-sql-comma.ts'),
        "import { sql } from 'kysely'; declare const db: any;\nexport function read() { return sql`SELECT * FROM users, sessions`.execute(db); }\n",
      ),
  ],
  [
    'executed using SQL',
    async (root) =>
      writeFile(
        path.join(root, 'apps/server/src/access/synthetic-sql-using.ts'),
        "import { sql } from 'kysely'; declare const db: any;\nexport function write() { return sql`DELETE FROM users USING sessions`.execute(db); }\n",
      ),
  ],
  [
    'executed table SQL',
    async (root) =>
      writeFile(
        path.join(root, 'apps/server/src/access/synthetic-sql-table.ts'),
        "import { sql } from 'kysely'; declare const db: any;\nexport function read() { return sql`TABLE users`.execute(db); }\n",
      ),
  ],
  [
    'executed truncate SQL',
    async (root) =>
      writeFile(
        path.join(root, 'apps/server/src/access/synthetic-sql-truncate.ts'),
        "import { sql } from 'kysely'; declare const db: any;\nexport function write() { return sql`TRUNCATE users`.execute(db); }\n",
      ),
  ],
  [
    'executed copy SQL',
    async (root) =>
      writeFile(
        path.join(root, 'apps/server/src/access/synthetic-sql-copy.ts'),
        "import { sql } from 'kysely'; declare const db: any;\nexport function read() { return sql`COPY users TO STDOUT`.execute(db); }\n",
      ),
  ],
  [
    'dynamic sql.raw execution',
    async (root) =>
      writeFile(
        path.join(root, 'apps/server/src/access/synthetic-sql-raw.ts'),
        "import { sql } from 'kysely'; declare const db: any; declare const statement: string;\nexport function read() { return sql.raw(statement).execute(db); }\n",
      ),
  ],
  [
    'direct executeQuery bypass',
    async (root) =>
      writeFile(
        path.join(root, 'apps/server/src/access/synthetic-direct-execute.ts'),
        `declare const db: any; declare const compiled: any;
export function run() { return db.executeQuery(compiled); }
`,
      ),
  ],
  [
    'direct pg-style raw query',
    async (root) =>
      writeFile(
        path.join(root, 'apps/server/src/access/synthetic-query.ts'),
        `declare const client: any;
export function read() { return client.query('SELECT * FROM users'); }
`,
      ),
  ],
  [
    'bound pg-style raw query',
    async (root) =>
      writeFile(
        path.join(root, 'apps/server/src/access/synthetic-bound-query.ts'),
        `declare const client: any; declare const statement: string;
export function read() { const query = client.query.bind(client); return query(statement); }
`,
      ),
  ],
  [
    'computed pg-style raw query',
    async (root) =>
      writeFile(
        path.join(root, 'apps/server/src/access/synthetic-computed-query.ts'),
        `declare const client: any; declare const statement: string;
export function read() { return client['query'](statement); }
`,
      ),
  ],
  [
    'object-destructured pg query',
    async (root) =>
      writeFile(
        path.join(root, 'apps/server/src/access/synthetic-query-destructure.ts'),
        `declare const client: any; declare const statement: string;
export function read() { const { query } = client; return query(statement); }
`,
      ),
  ],
  [
    'aliased pg client query',
    async (root) =>
      writeFile(
        path.join(root, 'apps/server/src/access/synthetic-aliased-client.ts'),
        `declare const client: any; declare const statement: string;
export function read() { const writer = client; return writer.query(statement); }
`,
      ),
  ],
  [
    'chained pg pool query',
    async (root) =>
      writeFile(
        path.join(root, 'apps/server/src/access/synthetic-pool-query.ts'),
        `declare const pool: any; declare const statement: string;
export function read() { return pool.connect().query(statement); }
`,
      ),
  ],
  [
    'aliased connected pg client query',
    async (root) =>
      writeFile(
        path.join(root, 'apps/server/src/access/synthetic-connected-client.ts'),
        `declare const pool: any; declare const statement: string;
export function read() { const rawClient = pool.connect(); return rawClient.query(statement); }
`,
      ),
  ],
  [
    'unknown receiver SQL query',
    async (root) =>
      writeFile(
        path.join(root, 'apps/server/src/access/synthetic-unknown-query.ts'),
        `declare const adapter: any;
export function read() { return adapter.query('SELECT * FROM users'); }
`,
      ),
  ],
  [
    'unknown receiver dynamic query',
    async (root) =>
      writeFile(
        path.join(root, 'apps/server/src/access/synthetic-dynamic-query.ts'),
        `declare const adapter: any; declare const statement: string;
export function read() { return adapter.query(statement); }
`,
      ),
  ],
  [
    'unknown receiver context query',
    async (root) =>
      writeFile(
        path.join(root, 'apps/server/src/access/synthetic-context-query.ts'),
        `declare const adapter: any;
export function setContext() { return adapter.query("SET LOCAL valtally.space_id = 'synthetic'"); }
`,
      ),
  ],
  [
    'unknown receiver computed query',
    async (root) =>
      writeFile(
        path.join(root, 'apps/server/src/access/synthetic-unknown-computed-query.ts'),
        `declare const adapter: any;
export function read() { return adapter['query']('SELECT * FROM users'); }
`,
      ),
  ],
  [
    'unknown receiver computed method query',
    async (root) =>
      writeFile(
        path.join(root, 'apps/server/src/access/synthetic-unknown-computed-method.ts'),
        `declare const adapter: any; const method: 'query' = 'query';
export function read() { return adapter[method]('SELECT * FROM users'); }
`,
      ),
  ],
  [
    'unknown receiver detached query',
    async (root) =>
      writeFile(
        path.join(root, 'apps/server/src/access/synthetic-unknown-detached-query.ts'),
        `declare const adapter: any; declare const statement: string;
export function read() { const query = adapter.query; return query(statement); }
`,
      ),
  ],
  [
    'unknown receiver destructured query',
    async (root) =>
      writeFile(
        path.join(root, 'apps/server/src/access/synthetic-unknown-destructured-query.ts'),
        `declare const adapter: any; declare const statement: string;
export function read() { const { query } = adapter; return query(statement); }
`,
      ),
  ],
  [
    'parameter-destructured raw query',
    async (root) =>
      writeFile(
        path.join(root, 'apps/server/src/access/synthetic-parameter-query.ts'),
        `declare const adapter: any; declare const statement: string;
export function read({ query } = adapter) { return query(statement); }
`,
      ),
  ],
  [
    'unknown receiver query call form',
    async (root) =>
      writeFile(
        path.join(root, 'apps/server/src/access/synthetic-unknown-query-call.ts'),
        `declare const adapter: any;
const query = adapter.query;
export function read() { return query.call(adapter, 'SELECT * FROM users'); }
`,
      ),
  ],
  [
    'unknown receiver query alias chain',
    async (root) =>
      writeFile(
        path.join(root, 'apps/server/src/access/synthetic-unknown-query-alias.ts'),
        `declare const adapter: any; declare const statement: string;
const query = adapter.query; const execute = query;
export function read() { return execute(statement); }
`,
      ),
  ],
  [
    'parenthesized unknown receiver query',
    async (root) =>
      writeFile(
        path.join(root, 'apps/server/src/access/synthetic-parenthesized-query.ts'),
        `declare const adapter: any; declare const statement: string;
export function read() { return (adapter.query)(statement); }
`,
      ),
  ],
  [
    'parenthesized computed unknown receiver query',
    async (root) =>
      writeFile(
        path.join(root, 'apps/server/src/access/synthetic-parenthesized-computed-query.ts'),
        `declare const adapter: any; declare const statement: string;
export function read() { return (adapter['query'])(statement); }
`,
      ),
  ],
  [
    'computed unknown receiver query call',
    async (root) =>
      writeFile(
        path.join(root, 'apps/server/src/access/synthetic-computed-query-call.ts'),
        `declare const adapter: any; declare const statement: string;
export function read() { return adapter['query'].call(adapter, statement); }
`,
      ),
  ],
  [
    'computed unknown receiver query apply',
    async (root) =>
      writeFile(
        path.join(root, 'apps/server/src/access/synthetic-computed-query-apply.ts'),
        `declare const adapter: any; declare const statement: string;
export function read() { return adapter['query'].apply(adapter, [statement]); }
`,
      ),
  ],
  [
    'computed unknown receiver query bind',
    async (root) =>
      writeFile(
        path.join(root, 'apps/server/src/access/synthetic-computed-query-bind.ts'),
        `declare const adapter: any; declare const statement: string;
export function read() { const query = adapter['query'].bind(adapter); return query(statement); }
`,
      ),
  ],
  [
    'unknown receiver query alias apply',
    async (root) =>
      writeFile(
        path.join(root, 'apps/server/src/access/synthetic-query-alias-apply.ts'),
        `declare const adapter: any; declare const statement: string;
const query = adapter.query;
export function read() { return query.apply(adapter, [statement]); }
`,
      ),
  ],
  [
    'unknown receiver query alias bind',
    async (root) =>
      writeFile(
        path.join(root, 'apps/server/src/access/synthetic-query-alias-bind.ts'),
        `declare const adapter: any; declare const statement: string;
const query = adapter.query;
export function read() { return query.bind(adapter)(statement); }
`,
      ),
  ],
  [
    'unknown receiver reset query',
    async (root) =>
      writeFile(
        path.join(root, 'apps/server/src/access/synthetic-reset-query.ts'),
        `declare const adapter: any;
export function reset() { return adapter.query('RESET valtally.space_id'); }
`,
      ),
  ],
  [
    'unknown receiver Kysely destructuring',
    async (root) =>
      writeFile(
        path.join(root, 'apps/server/src/access/synthetic-unknown-kysely-destructure.ts'),
        `declare const adapter: any;
export function read() { const { selectFrom } = adapter; return selectFrom('users'); }
`,
      ),
  ],
  [
    'unknown receiver computed Kysely destructuring',
    async (root) =>
      writeFile(
        path.join(root, 'apps/server/src/access/synthetic-unknown-kysely-computed-destructure.ts'),
        `declare const adapter: any;
export function read() { const { ['selectFrom']: read } = adapter; return read('users'); }
`,
      ),
  ],
  [
    'unknown receiver Kysely join destructuring',
    async (root) =>
      writeFile(
        path.join(root, 'apps/server/src/access/synthetic-unknown-kysely-join.ts'),
        `declare const builder: any;
export function read() { const { innerJoin } = builder; return innerJoin.call(builder, 'sessions', () => true); }
`,
      ),
  ],
  [
    'detached unknown raw builder',
    async (root) =>
      writeFile(
        path.join(root, 'apps/server/src/access/synthetic-detached-raw.ts'),
        `declare const unknownSource: { raw(statement: string): unknown };
export function read() { const raw = unknownSource.raw; return raw('SELECT * FROM users'); }
`,
      ),
  ],
  [
    'database alias response stream disguise',
    async (root) =>
      writeFile(
        path.join(root, 'apps/server/src/access/synthetic-raw-stream.ts'),
        `declare const db: any;
export function read() { const reply = db; reply.raw.once('finish', () => undefined); }
`,
      ),
  ],
  [
    'bound unknown raw builder',
    async (root) =>
      writeFile(
        path.join(root, 'apps/server/src/access/synthetic-bound-raw.ts'),
        `declare const unknownSource: { raw(statement: string): unknown };
export function read() { const raw = unknownSource.raw.bind(unknownSource); return raw('SELECT * FROM users'); }
`,
      ),
  ],
  [
    'parenthesized raw builder',
    async (root) =>
      writeFile(
        path.join(root, 'apps/server/src/access/synthetic-raw.ts'),
        `import { sql } from 'kysely'; declare const db: any;
export function read() { return (sql).raw('SELECT * FROM users').execute(db); }
`,
      ),
  ],
  [
    'top-level scheduler',
    async (root) =>
      writeFile(
        path.join(root, 'apps/server/src/access/synthetic-top-level-scheduler.ts'),
        `declare const run: () => void;
setImmediate(run);
`,
      ),
  ],
  [
    'direct setImmediate scheduler',
    async (root) =>
      writeFile(
        path.join(root, 'apps/server/src/access/synthetic-direct-immediate.ts'),
        `export function start(run: () => void) { setImmediate(run); }
`,
      ),
  ],
  [
    'direct queueMicrotask scheduler',
    async (root) =>
      writeFile(
        path.join(root, 'apps/server/src/access/synthetic-direct-microtask.ts'),
        `export function start(run: () => void) { queueMicrotask(run); }
`,
      ),
  ],
  [
    'direct nextTick scheduler',
    async (root) =>
      writeFile(
        path.join(root, 'apps/server/src/access/synthetic-direct-next-tick.ts'),
        `export function start(run: () => void) { process.nextTick(run); }
`,
      ),
  ],
  [
    'direct subscription worker',
    async (root) =>
      writeFile(
        path.join(root, 'apps/server/src/access/synthetic-subscription.ts'),
        `declare const feed: { subscribe(run: () => void): void };
export function start(run: () => void) { feed.subscribe(run); }
`,
      ),
  ],
  [
    'direct async iterator worker',
    async (root) =>
      writeFile(
        path.join(root, 'apps/server/src/access/synthetic-async-iterator.ts'),
        `export async function consume(values: AsyncIterable<unknown>) { for await (const value of values) void value; }
`,
      ),
  ],
  [
    'direct while worker loop',
    async (root) =>
      writeFile(
        path.join(root, 'apps/server/src/access/synthetic-while-loop.ts'),
        `export async function repeat() { while (true) await Promise.resolve(); }
`,
      ),
  ],
  [
    'scheduler alias',
    async (root) =>
      writeFile(
        path.join(root, 'apps/server/src/access/synthetic-scheduler.ts'),
        `export function start(run: () => void) { const schedule = setImmediate; schedule(run); }
`,
      ),
  ],
  [
    'imported scheduler alias',
    async (root) =>
      writeFile(
        path.join(root, 'apps/server/src/access/synthetic-imported-scheduler.ts'),
        `import { setImmediate as schedule } from 'node:timers';
export function start(run: () => void) { schedule(run); }
`,
      ),
  ],
  [
    'bare timer named import',
    async (root) =>
      writeFile(
        path.join(root, 'apps/server/src/access/synthetic-bare-timer-import.ts'),
        `import { setImmediate as schedule } from 'timers';
export function start(run: () => void) { schedule(run); }
`,
      ),
  ],
  [
    'bare timer namespace import',
    async (root) =>
      writeFile(
        path.join(root, 'apps/server/src/access/synthetic-bare-timer-namespace.ts'),
        `import * as timers from 'timers';
export function start(run: () => void) { timers.setImmediate(run); }
`,
      ),
  ],
  [
    'destructured scheduler alias',
    async (root) =>
      writeFile(
        path.join(root, 'apps/server/src/access/synthetic-destructured-scheduler.ts'),
        `import * as timers from 'node:timers';
export function start(run: () => void) { const { setImmediate: schedule } = timers; schedule(run); }
`,
      ),
  ],
  [
    'parameter-destructured scheduler alias',
    async (root) =>
      writeFile(
        path.join(root, 'apps/server/src/access/synthetic-parameter-scheduler.ts'),
        `export function start(run: () => void, { setImmediate: schedule } = globalThis) { schedule(run); }
`,
      ),
  ],
  [
    'parameter-destructured scheduler spread alias',
    async (root) =>
      writeFile(
        path.join(root, 'apps/server/src/access/synthetic-parameter-scheduler-spread.ts'),
        `export function start(run: () => void, { setImmediate: schedule } = { ...{ setImmediate } }) { schedule(run); }
`,
      ),
  ],
  [
    'parameter-rest scheduler namespace',
    async (root) =>
      writeFile(
        path.join(root, 'apps/server/src/access/synthetic-parameter-rest-scheduler.ts'),
        `export function start(run: () => void, { ...timers } = globalThis) { timers.setImmediate(run); }
`,
      ),
  ],
  [
    'bound scheduler alias',
    async (root) =>
      writeFile(
        path.join(root, 'apps/server/src/access/synthetic-bound-scheduler.ts'),
        `export function start(run: () => void) { const schedule = setImmediate.bind(globalThis); schedule(run); }
`,
      ),
  ],
  [
    'global scheduler property',
    async (root) =>
      writeFile(
        path.join(root, 'apps/server/src/access/synthetic-global-scheduler.ts'),
        'export function start(run: () => void) { globalThis.setImmediate(run); }\n',
      ),
  ],
  [
    'global scheduler property alias',
    async (root) =>
      writeFile(
        path.join(root, 'apps/server/src/access/synthetic-global-scheduler-alias.ts'),
        'export function start(run: () => void) { const schedule = globalThis.setImmediate; schedule(run); }\n',
      ),
  ],
  [
    'global scheduler namespace alias',
    async (root) =>
      writeFile(
        path.join(root, 'apps/server/src/access/synthetic-global-scheduler-namespace.ts'),
        'export function start(run: () => void) { const timers = globalThis; timers.setImmediate(run); }\n',
      ),
  ],
  [
    'setup initializer local alias',
    async (root) =>
      writeFile(
        path.join(root, 'apps/server/src/access/synthetic-setup-alias.ts'),
        `import { maintainSetupAuthority } from './setup-authority.js';
declare const options: any;
const second = maintainSetupAuthority;
export function start() { return second(options); }
`,
      ),
  ],
  [
    'setup initializer assignment alias',
    async (root) =>
      writeFile(
        path.join(root, 'apps/server/src/access/synthetic-setup-assignment.ts'),
        `import { maintainSetupAuthority } from './setup-authority.js';
declare const options: any;
let second: typeof maintainSetupAuthority;
second = maintainSetupAuthority;
export function start() { return second(options); }
`,
      ),
  ],
  [
    'setup initializer property assignment',
    async (root) =>
      writeFile(
        path.join(root, 'apps/server/src/access/synthetic-setup-property-assignment.ts'),
        `import { maintainSetupAuthority } from './setup-authority.js';
declare const options: any;
const holder: { second?: typeof maintainSetupAuthority } = {};
holder.second = maintainSetupAuthority;
export function start() { return holder.second?.(options); }
`,
      ),
  ],
  [
    'setup initializer binding default',
    async (root) =>
      writeFile(
        path.join(root, 'apps/server/src/access/synthetic-setup-binding-default.ts'),
        `import { maintainSetupAuthority } from './setup-authority.js';
declare const options: any;
const [second = maintainSetupAuthority] = [];
export function start() { return second(options); }
`,
      ),
  ],
  [
    'setup initializer parameter default',
    async (root) =>
      writeFile(
        path.join(root, 'apps/server/src/access/synthetic-setup-parameter-default.ts'),
        `import { maintainSetupAuthority } from './setup-authority.js';
declare const options: any;
export function start(second = maintainSetupAuthority) { return second(options); }
`,
      ),
  ],
  [
    'setup initializer array parameter',
    async (root) =>
      writeFile(
        path.join(root, 'apps/server/src/access/synthetic-setup-array-parameter.ts'),
        `import { maintainSetupAuthority } from './setup-authority.js';
declare const options: any;
export function start([second] = [maintainSetupAuthority]) { return second(options); }
`,
      ),
  ],
  [
    'setup initializer parameter array-rest',
    async (root) =>
      writeFile(
        path.join(root, 'apps/server/src/access/synthetic-setup-parameter-array-rest.ts'),
        `import { maintainSetupAuthority } from './setup-authority.js';
declare const options: any;
export function start([...[second]] = [maintainSetupAuthority]) { return second(options); }
`,
      ),
  ],
  [
    'setup initializer variable array-rest',
    async (root) =>
      writeFile(
        path.join(root, 'apps/server/src/access/synthetic-setup-variable-array-rest.ts'),
        `import { maintainSetupAuthority } from './setup-authority.js';
declare const options: any;
const [...[second]] = [maintainSetupAuthority];
export function start() { return second(options); }
`,
      ),
  ],
  [
    'setup initializer inline-spread array-rest',
    async (root) =>
      writeFile(
        path.join(root, 'apps/server/src/access/synthetic-setup-inline-spread-rest.ts'),
        `import { maintainSetupAuthority } from './setup-authority.js';
declare const options: any;
const [...[second]] = [...([maintainSetupAuthority] as const)];
export function start() { return second(options); }
`,
      ),
  ],
  [
    'setup initializer object parameter',
    async (root) =>
      writeFile(
        path.join(root, 'apps/server/src/access/synthetic-setup-object-parameter.ts'),
        `import { maintainSetupAuthority } from './setup-authority.js';
declare const options: any;
export function start({ second } = { second: maintainSetupAuthority }) { return second(options); }
`,
      ),
  ],
  [
    'setup initializer named-spread parameter',
    async (root) =>
      writeFile(
        path.join(root, 'apps/server/src/access/synthetic-setup-named-spread.ts'),
        `import { maintainSetupAuthority } from './setup-authority.js';
declare const options: any;
export function start({ second } = { ...{ second: maintainSetupAuthority } }) { return second(options); }
`,
      ),
  ],
  [
    'setup initializer object-rest parameter',
    async (root) =>
      writeFile(
        path.join(root, 'apps/server/src/access/synthetic-setup-object-rest-parameter.ts'),
        `import { maintainSetupAuthority } from './setup-authority.js';
declare const options: any;
export function start({ ...holder } = { second: maintainSetupAuthority }) { return holder.second(options); }
`,
      ),
  ],
  [
    'setup initializer object-rest spread parameter',
    async (root) =>
      writeFile(
        path.join(root, 'apps/server/src/access/synthetic-setup-object-rest-spread.ts'),
        `import { maintainSetupAuthority } from './setup-authority.js';
declare const options: any;
export function start({ ...holder } = { ...{ second: maintainSetupAuthority } }) { return holder.second(options); }
`,
      ),
  ],
  [
    'setup initializer call form',
    async (root) =>
      writeFile(
        path.join(root, 'apps/server/src/access/synthetic-setup-call.ts'),
        `import { maintainSetupAuthority } from './setup-authority.js';
declare const options: any;
export function start() { return maintainSetupAuthority.call(undefined, options); }
`,
      ),
  ],
  [
    'setup initializer apply form',
    async (root) =>
      writeFile(
        path.join(root, 'apps/server/src/access/synthetic-setup-apply.ts'),
        `import { maintainSetupAuthority } from './setup-authority.js';
declare const options: any;
export function start() { return maintainSetupAuthority.apply(undefined, [options]); }
`,
      ),
  ],
  [
    'setup initializer bind form',
    async (root) =>
      writeFile(
        path.join(root, 'apps/server/src/access/synthetic-setup-bind.ts'),
        `import { maintainSetupAuthority } from './setup-authority.js';
declare const options: any;
export function start() { return maintainSetupAuthority.bind(undefined)(options); }
`,
      ),
  ],
  [
    'setup initializer re-export',
    async (root) => {
      await writeFile(
        path.join(root, 'apps/server/src/access/synthetic-setup-export.ts'),
        `export { maintainSetupAuthority as second } from './setup-authority.js';
`,
      );
      await writeFile(
        path.join(root, 'apps/server/src/access/synthetic-setup-export-consumer.ts'),
        `import { second } from './synthetic-setup-export.js';
declare const options: any;
export function start() { return second(options); }
`,
      );
    },
  ],
  [
    'scheduler direct re-export',
    async (root) => {
      await writeFile(
        path.join(root, 'apps/server/src/access/synthetic-timer-export.ts'),
        `export { setImmediate as schedule } from 'node:timers';
`,
      );
      await writeFile(
        path.join(root, 'apps/server/src/access/synthetic-timer-export-consumer.ts'),
        `import { schedule } from './synthetic-timer-export.js';
export function start(run: () => void) { schedule(run); }
`,
      );
    },
  ],
  [
    'scheduler local alias export',
    async (root) => {
      await writeFile(
        path.join(root, 'apps/server/src/access/synthetic-timer-local-export.ts'),
        `import { setImmediate as schedule } from 'node:timers';
export { schedule };
`,
      );
      await writeFile(
        path.join(root, 'apps/server/src/access/synthetic-timer-local-export-consumer.ts'),
        `import { schedule } from './synthetic-timer-local-export.js';
export function start(run: () => void) { schedule(run); }
`,
      );
    },
  ],
  [
    'scheduler exported binding pattern',
    async (root) => {
      await writeFile(
        path.join(root, 'apps/server/src/access/synthetic-timer-binding-export.ts'),
        `import * as timers from 'node:timers';
export const { setImmediate: schedule } = timers;
`,
      );
      await writeFile(
        path.join(root, 'apps/server/src/access/synthetic-timer-binding-consumer.ts'),
        `import { schedule } from './synthetic-timer-binding-export.js';
export function start(run: () => void) { schedule(run); }
`,
      );
    },
  ],
  [
    'scheduler default bound export',
    async (root) =>
      writeFile(
        path.join(root, 'apps/server/src/access/synthetic-timer-default-export.ts'),
        `export default setImmediate.bind(globalThis);
`,
      ),
  ],
  [
    'scheduler exported array binding',
    async (root) =>
      writeFile(
        path.join(root, 'apps/server/src/access/synthetic-timer-array-export.ts'),
        `export const [schedule] = [setImmediate];
void schedule;
`,
      ),
  ],
  [
    'scheduler exported binding default',
    async (root) =>
      writeFile(
        path.join(root, 'apps/server/src/access/synthetic-timer-default-binding.ts'),
        `export const [schedule = setImmediate] = [];
void schedule;
`,
      ),
  ],
  [
    'scheduler parameter default',
    async (root) =>
      writeFile(
        path.join(root, 'apps/server/src/access/synthetic-timer-parameter-default.ts'),
        `export function start(run: () => void, schedule = setImmediate) { schedule(run); }
`,
      ),
  ],
  [
    'scheduler array parameter',
    async (root) =>
      writeFile(
        path.join(root, 'apps/server/src/access/synthetic-scheduler-array-parameter.ts'),
        `export function start(run: () => void, [schedule] = [setImmediate]) { schedule(run); }
`,
      ),
  ],
  [
    'scheduler parameter array-rest',
    async (root) =>
      writeFile(
        path.join(root, 'apps/server/src/access/synthetic-scheduler-parameter-array-rest.ts'),
        `export function start(run: () => void, [...[schedule]] = [setImmediate]) { schedule(run); }
`,
      ),
  ],
  [
    'scheduler variable array-rest',
    async (root) =>
      writeFile(
        path.join(root, 'apps/server/src/access/synthetic-scheduler-variable-array-rest.ts'),
        `export function start(run: () => void) { const [...[schedule]] = [setImmediate]; schedule(run); }
`,
      ),
  ],
  [
    'scheduler inline-spread array-rest',
    async (root) =>
      writeFile(
        path.join(root, 'apps/server/src/access/synthetic-scheduler-inline-spread-rest.ts'),
        `export function start(run: () => void) { const [...[schedule]] = [...([setImmediate] as const)]; schedule(run); }
`,
      ),
  ],
  [
    'scheduler call form',
    async (root) =>
      writeFile(
        path.join(root, 'apps/server/src/access/synthetic-scheduler-call.ts'),
        `export function start(run: () => void) { setImmediate.call(globalThis, run); }
`,
      ),
  ],
  [
    'scheduler apply form',
    async (root) =>
      writeFile(
        path.join(root, 'apps/server/src/access/synthetic-scheduler-apply.ts'),
        `export function start(run: () => void) { setImmediate.apply(globalThis, [run]); }
`,
      ),
  ],
  [
    'recursive Promise worker',
    async (root) =>
      writeFile(
        path.join(root, 'apps/server/src/access/synthetic-promise.ts'),
        `export function start() { void Promise.resolve().then(start); }
`,
      ),
  ],
  [
    'aliased recursive Promise worker',
    async (root) =>
      writeFile(
        path.join(root, 'apps/server/src/access/synthetic-promise-alias.ts'),
        `export function start() { const again = start; void Promise.resolve().then(again); }
`,
      ),
  ],
  [
    'unregistered workspace package',
    async (root) => {
      await mkdir(path.join(root, 'apps/worker'), { recursive: true });
      await writeFile(
        path.join(root, 'apps/worker/package.json'),
        `${JSON.stringify({ name: '@valtally/worker', private: true, scripts: { worker: 'node worker.js' } }, null, 2)}\n`,
      );
    },
  ],
  [
    'registered workspace worker source',
    async (root) => {
      await mkdir(path.join(root, 'apps/worker/src'), { recursive: true });
      await writeFile(
        path.join(root, 'apps/worker/package.json'),
        `${JSON.stringify({ name: '@valtally/worker', private: true, scripts: { build: 'tsc' } }, null, 2)}\n`,
      );
      await writeFile(
        path.join(root, 'apps/worker/src/worker.ts'),
        'export function start(run: () => void) { setImmediate(run); }\n',
      );
      await json(root, REGISTRY, (value) => {
        value.process.packages['apps/worker/package.json'] = ['build'];
      });
    },
  ],
  [
    'unsupported workspace package pattern',
    async (root) => replaceRequired(root, 'pnpm-workspace.yaml', '  - apps/*', '  - packages/*'),
  ],
  [
    'M0 table profile reassignment',
    async (root) => {
      await json(root, REGISTRY, (value) => {
        value.tables.users[0] = 'space-root';
      });
    },
  ],
  [
    'M0 profile tuple reassignment',
    async (root) => {
      await json(root, REGISTRY, (value) => {
        value.profiles['actor-runtime'][1] = 'instance-scoped';
      });
      await replaceRequired(
        root,
        'docs/engineering/tenancy-conformance.md',
        '| `users` | Spaces & Access | `actor-runtime` | `foundation` | actor-scoped |',
        '| `users` | Spaces & Access | `actor-runtime` | `foundation` | instance-scoped |',
      );
    },
  ],
  [
    'M0 table family retirement',
    async (root) => {
      await json(root, REGISTRY, (value) => {
        value.tables.users[1] = 'reports';
        value.deferred = value.deferred.filter((row) => !row.startsWith('reports|'));
      });
      await replaceRequired(
        root,
        'docs/engineering/tenancy-conformance.md',
        '| `users` | Spaces & Access | `actor-runtime` | `foundation` |',
        '| `users` | Spaces & Access | `actor-runtime` | `reports` |',
      );
      await replaceRequired(
        root,
        'docs/engineering/tenancy-conformance.md',
        '| `reports` | not yet existent | introducing slice; final cross-space coverage | `family-concrete` |\n',
        '',
      );
    },
  ],
  [
    'M0 module root expansion',
    async (root) => {
      await mkdir(path.join(root, 'apps/server/src/reports'), { recursive: true });
      await writeFile(
        path.join(root, 'apps/server/src/reports/read.ts'),
        `// tenancy-family: reports
declare const db: any;
export function report() { return db.selectFrom('users').select('id').execute(); }
`,
      );
      await json(root, REGISTRY, (value) => {
        value.modules.access.push('reports/');
        value.consumers.push('users|reports/read.ts#report|read|reports');
        value.deferred = value.deferred.filter((row) => !row.startsWith('reports|'));
      });
      await appendHumanConsumer(root, 'users', '`reports/read.ts#report` (read; `reports`)');
      await replaceRequired(
        root,
        'docs/engineering/tenancy-conformance.md',
        '| `reports` | not yet existent | introducing slice; final cross-space coverage | `family-concrete` |\n',
        '',
      );
    },
  ],
  [
    'unknown table family',
    async (root) => {
      await json(root, REGISTRY, (value) => {
        value.tables.synthetic_rows = ['actor-runtime', 'mystery', 'catalog-exact'];
      });
      await replaceRequired(
        root,
        'docs/engineering/tenancy-conformance.md',
        '<!-- tenancy-registry:tables:end -->',
        '| `synthetic_rows` | Spaces & Access | `actor-runtime` | `mystery` | actor-scoped |  | `not-space-owned` | `not-applicable` | `none` | `catalog-exact` |\n<!-- tenancy-registry:tables:end -->',
      );
    },
  ],
  [
    'table-only family retirement',
    async (root) => {
      await json(root, REGISTRY, (value) => {
        value.tables.synthetic_reports = ['actor-runtime', 'reports', 'catalog-exact'];
        value.deferred = value.deferred.filter((row) => !row.startsWith('reports|'));
      });
      await replaceRequired(
        root,
        'docs/engineering/tenancy-conformance.md',
        '<!-- tenancy-registry:tables:end -->',
        '| `synthetic_reports` | Spaces & Access | `actor-runtime` | `reports` | actor-scoped |  | `not-space-owned` | `not-applicable` | `none` | `catalog-exact` |\n<!-- tenancy-registry:tables:end -->',
      );
      await replaceRequired(
        root,
        'docs/engineering/tenancy-conformance.md',
        '| `reports` | not yet existent | introducing slice; final cross-space coverage | `family-concrete` |\n',
        '',
      );
    },
  ],
  [
    'unexecuted worker evidence case',
    async (root) => {
      await writeFile(
        path.join(root, 'apps/server/src/access/synthetic-worker-evidence.ts'),
        `export function start(run: () => void) { setImmediate(run); }
`,
      );
      await json(root, REGISTRY, (value) => {
        value.evidence = [
          'synthetic-worker-evidence|background jobs|access/synthetic-worker-evidence.ts#start|unexecuted-worker-case',
        ];
        value.workers = {
          count: 1,
          result: 'worker-conformance-evidence',
          entries: [
            'access/synthetic-worker-evidence.ts#start|setImmediate|background jobs|synthetic-worker-evidence',
          ],
        };
        value.deferred = value.deferred.filter((row) => !row.startsWith('background jobs|'));
      });
      await replaceRequired(
        root,
        'docs/engineering/tenancy-conformance.md',
        '| `plugins/calendar/worker.ts#startScheduleWorker` | 1 | `background jobs` | `calendar-worker` |',
        '| `access/synthetic-worker-evidence.ts#start` | 1 | `background jobs` | `synthetic-worker-evidence` |',
      );
    },
  ],
  [
    'unexecuted positive-dispatcher evidence',
    async (root) => {
      await json(root, REGISTRY, (value) => {
        value.evidence = [
          'positive-dispatcher-claim-evidence|positive dispatcher claim metadata grant|access/dispatcher.ts#claim|unexecuted-dispatcher-case',
        ];
        value.deferred = value.deferred.filter(
          (row) => !row.startsWith('positive dispatcher claim metadata grant|'),
        );
      });
      await replaceRequired(
        root,
        'docs/engineering/tenancy-conformance.md',
        '| `positive dispatcher claim metadata grant` | not yet existent | dispatcher and handler integration | `positive-dispatcher-claim-evidence` |\n',
        '',
      );
    },
  ],
  [
    'report consumer registered as foundation',
    async (root) => {
      await writeFile(
        path.join(root, 'apps/server/src/access/report.ts'),
        `// tenancy-family: reports
declare const db: any;
export function report() { return db.selectFrom('users').select('id').execute(); }
`,
      );
      await json(root, REGISTRY, (value) => {
        const family = value.consumers[0].split('|').length === 4 ? '|foundation' : '';
        value.consumers.push(`users|access/report.ts#report|read${family}`);
      });
      await appendHumanConsumer(root, 'users', '`access/report.ts#report` (read; `foundation`)');
    },
  ],
  [
    'ambiguous consumer identity',
    async (root) => {
      await writeFile(
        path.join(root, 'apps/server/src/access/ambiguous-consumer.ts'),
        `// tenancy-family: foundation
declare const db: any;
class First { read() { return db.selectFrom('users').select('id').execute(); } }
class Second { read() { return db.selectFrom('users').select('id').execute(); } }
void First; void Second;
`,
      );
      await json(root, REGISTRY, (value) => {
        value.consumers.push('users|access/ambiguous-consumer.ts#read|read|foundation');
      });
      await appendHumanConsumer(
        root,
        'users',
        '`access/ambiguous-consumer.ts#read` (read; `foundation`)',
      );
    },
  ],
  [
    'unbounded do loop',
    async (root) =>
      writeFile(
        path.join(root, 'apps/server/src/access/unbounded-do-loop.ts'),
        `export async function consume() { do { await Promise.resolve(); } while (true); }
`,
      ),
  ],
  [
    'unbounded true-for loop',
    async (root) =>
      writeFile(
        path.join(root, 'apps/server/src/access/unbounded-true-for-loop.ts'),
        `export async function repeat() { for (; true;) await Promise.resolve(); }
`,
      ),
  ],
  [
    'file-root prefix consumer',
    async (root) => {
      await writeFile(
        path.join(root, 'apps/server/src/tenancy.ts-backdoor.ts'),
        `// tenancy-family: foundation
declare const db: any;
export function read() { return db.selectFrom('users').select('id').execute(); }
`,
      );
      await json(root, REGISTRY, (value) => {
        value.consumers.push('users|tenancy.ts-backdoor.ts#read|read|foundation');
      });
      await replaceRequired(
        root,
        'docs/engineering/tenancy-conformance.md',
        '`access/integration-administration.ts#authorized` (read; `foundation`) | `not-space-owned`',
        '`access/integration-administration.ts#authorized` (read; `foundation`); `tenancy.ts-backdoor.ts#read` (read; `foundation`) | `not-space-owned`',
      );
    },
  ],
  [
    'consumer family hidden from Markdown',
    async (root) => {
      await writeFile(
        path.join(root, 'apps/server/src/access/report-visible.ts'),
        `// tenancy-family: reports
declare const db: any;
export function report() { return db.selectFrom('synthetic_reports').select('id').execute(); }
`,
      );
      await json(root, REGISTRY, (value) => {
        value.tables.synthetic_reports = ['actor-runtime', 'reports', 'catalog-exact'];
        value.consumers.push('synthetic_reports|access/report-visible.ts#report|read|reports');
        value.deferred = value.deferred.filter((row) => !row.startsWith('reports|'));
      });
      await replaceRequired(
        root,
        'docs/engineering/tenancy-conformance.md',
        '<!-- tenancy-registry:tables:end -->',
        '| `synthetic_reports` | Spaces & Access | `actor-runtime` | `reports` | actor-scoped | `access/report-visible.ts#report` (read) | `not-space-owned` | `not-applicable` | `none` | `catalog-exact` |\n<!-- tenancy-registry:tables:end -->',
      );
      await replaceRequired(
        root,
        'docs/engineering/tenancy-conformance.md',
        '| `reports` | not yet existent | introducing slice; final cross-space coverage | `family-concrete` |\n',
        '',
      );
    },
  ],
  [
    'extra plain-cell Markdown row',
    (root) =>
      replaceRequired(
        root,
        'docs/engineering/tenancy-conformance.md',
        '<!-- tenancy-registry:tables:end -->',
        '| users | duplicate unregistered row |\n<!-- tenancy-registry:tables:end -->',
      ),
  ],
  [
    'duplicate Markdown registry block',
    async (root) => {
      const record = path.join(root, 'docs/engineering/tenancy-conformance.md');
      const contents = await readFile(record, 'utf8');
      const start = contents.indexOf('<!-- tenancy-registry:tables:start -->');
      const finish =
        contents.indexOf('<!-- tenancy-registry:tables:end -->') +
        '<!-- tenancy-registry:tables:end -->'.length;
      assert.ok(start >= 0 && finish > start, 'registry block is missing');
      await writeFile(record, `${contents}\n${contents.slice(start, finish)}\n`);
    },
  ],
  [
    'extra Markdown end marker before its start',
    async (root) =>
      replaceRequired(
        root,
        'docs/engineering/tenancy-conformance.md',
        '<!-- tenancy-registry:tables:start -->',
        '<!-- tenancy-registry:tables:end -->\n<!-- tenancy-registry:tables:start -->',
      ),
  ],
];

const mutationDiagnostics = new Map([
  [
    'unauthorized setup retry scheduler',
    'worker schedulers: missing:access/setup-authority.ts#duplicate|setTimeout',
  ],
  ['package process', 'apps/server/package.json scripts: missing:dispatch'],
  ['Docker process', 'Docker process inventory differs'],
  ['Compose process', 'Compose processes: missing:dispatch|dispatch'],
  ['human module cell drift', 'human tables table differs from the registry'],
  ['human profile cell drift', 'human tables table differs from the registry'],
  [
    'table tuple without a live case',
    'table synthetic_rows must contain 3 or more trimmed strings',
  ],
  ['consumer family must retire its deferred row', 'deferred state contradicts reports'],
  ['blank deferred owner', 'deferred 0 must have 3 fields'],
  ['wrong deferred owner', 'deferred contract is not exact: reconciliation'],
  [
    'premature positive dispatcher claim retirement',
    'deferred state contradicts positive dispatcher claim metadata grant',
  ],
  [
    'premature handler ownership retirement',
    'deferred state contradicts handler ownership recheck',
  ],
  ['duplicate worker path', 'worker paths contains a duplicate'],
  ['worker count mismatch', 'worker count differs from entries'],
  ['worker command without an entry', 'worker commands: missing:dispatch'],
  ['corrupt no-worker result', 'worker result contradicts its entries'],
]);

const falseGreenDiagnostics = new Map([
  ['page CTE receiver drift', 'unregistered table summary_accounts'],
  ['import CTE receiver drift', 'unregistered table summary_accounts'],
  ['shadowed CTE callback receiver', 'unregistered table report_postings'],
  ['debt CTE receiver drift', 'unregistered table summary_revisions'],
  ['registered foreign table write', 'consumer belongs to the wrong module'],
  ['allocation unregistered relation', 'unregistered table'],
  ['allocation dynamic relation', 'dynamic table reference'],
  ['inline join unregistered relation', 'unregistered table'],
  ['inline join dynamic relation', 'dynamic table reference'],
  ['mutable reviewed query alias', 'reviewed query owner changed'],
  ['unknown query alias', 'dynamic table reference'],
  ['reviewed query tenant drift', 'reviewed query owner changed'],
  ['reviewed CTE callback drift', 'reviewed query owner changed'],
  ['reviewed journal tenant join drift', 'reviewed query owner changed'],
  ['hidden physical table in CTE callback', 'reviewed query owner changed'],
  ['CTE name from a separate receiver', 'unregistered table'],
  ['stale reviewed query owner digest', 'reviewed query owner changed'],
  ['guarded reader expiry drift', 'guarded read connection changed'],
  ['runtime plan cache bound drift', 'guarded runtime query pool changed'],
  ['runtime prepared statement substitution', 'raw query bypass'],
  ['guarded reader statement substitution', 'raw query bypass'],
  ['helper join outside the reviewed journal', 'detached Kysely leftJoin'],
  ['unused reviewed query owner digest', 'query owners: stale:'],
  ['CTE name outside the reviewed owner', 'unregistered table'],
  ['detached scalar drift', 'table-bearing or detached SQL fragment'],
  ['reviewed category ancestor tenant drift', 'table-bearing or detached SQL fragment'],
  ['reviewed category ancestor bound drift', 'table-bearing or detached SQL fragment'],
  ['bounded timer callback drift', 'bounded timers: stale:'],
  ['bounded timer delay drift', 'bounded timers: stale:'],
  ['duplicate bounded timer', 'duplicate bounded timer'],
  ['finite money focus selection guard drift', 'finite sites: stale:'],
  ['finite bank polling cleanup drift', 'finite sites: stale:'],
  ['finite deletion batch drift', 'finite sites: stale:'],
  ['integration polling cleanup drift', 'finite sites: stale:'],
  ['integration polling abort drift', 'finite sites: stale:'],
  ['journal prefetch page cap drift', 'bounded timers: stale:'],
  ['quick entry debounce delay drift', 'bounded timers: stale:'],
  ['finite identity byte cap drift', 'finite sites: stale:'],
  ['finite identity deadline drift', 'finite sites: stale:'],
  ['finite directory deadline drift', 'finite sites: stale:'],
  ['finite payment body cap drift', 'finite sites: stale:'],
  ['finite payment deadline drift', 'finite sites: stale:'],
  ['duplicate finite payment reader', 'duplicate finite site'],
  ['finite actor page cap drift', 'finite sites: stale:'],
  ['import runner polling deadline drift', 'finite sites: stale:'],
  ['import runner relay deadline drift', 'finite sites: stale:'],
  ['import runner polling deadline removal', 'finite sites: stale:'],
  ['finite actor cursor drift', 'finite sites: stale:'],
  ['finite bank actor loop drift', 'finite sites: stale:'],
  ['finite crypto actor loop drift', 'finite sites: stale:'],
  ['finite calendar actor loop drift', 'finite sites: stale:'],
  ['stale finite site digest', 'finite sites: stale:'],
  ['finite owner expansion', 'invalid finite site:'],

  ['computed dynamic table method', 'computed database method'],
  ['computed literal table method', 'computed database method'],
  ['detached table method', 'detached or bound database method'],
  ['bound table method', 'detached or bound database method'],
  ['table method call form', 'detached or bound database method'],
  ['table method apply form', 'detached or bound database method'],
  ['executeQuery extraction', 'detached or bound database method'],
  ['object-destructured table method', 'detached or bound database method'],
  ['parameter-destructured table method', 'detached or bound database method'],
  ['parameter-rest database alias', 'computed database method'],
  ['aliased Kysely sql import', 'aliased sql'],
  ['executed joined SQL', 'unreviewed executed SQL'],
  ['executed comma SQL', 'unreviewed executed SQL'],
  ['executed using SQL', 'unreviewed executed SQL'],
  ['executed table SQL', 'unreviewed executed SQL'],
  ['executed truncate SQL', 'unreviewed executed SQL'],
  ['executed copy SQL', 'unreviewed executed SQL'],
  ['dynamic sql.raw execution', 'unreviewed sql.raw'],
  ['direct executeQuery bypass', 'raw query bypass'],
  ['direct pg-style raw query', 'raw query bypass'],
  ['bound pg-style raw query', 'detached or bound raw query'],
  ['computed pg-style raw query', 'computed database method'],
  ['object-destructured pg query', 'detached or bound raw query'],
  ['aliased pg client query', 'raw query bypass'],
  ['chained pg pool query', 'raw query bypass'],
  ['aliased connected pg client query', 'raw query bypass'],
  ['unknown receiver SQL query', 'raw query bypass'],
  ['unknown receiver dynamic query', 'raw query bypass'],
  ['unknown receiver context query', 'raw query bypass'],
  ['unknown receiver computed query', 'raw query bypass'],
  ['unknown receiver computed method query', 'raw query bypass'],
  ['unknown receiver detached query', 'detached or bound raw query'],
  ['unknown receiver destructured query', 'detached or bound raw query'],
  ['parameter-destructured raw query', 'detached or bound raw query'],
  ['unknown receiver query call form', 'detached or bound raw query'],
  ['unknown receiver query alias chain', 'detached or bound raw query'],
  ['parenthesized unknown receiver query', 'raw query bypass'],
  ['parenthesized computed unknown receiver query', 'raw query bypass'],
  ['computed unknown receiver query call', 'detached or bound raw query'],
  ['computed unknown receiver query apply', 'detached or bound raw query'],
  ['computed unknown receiver query bind', 'detached or bound raw query'],
  ['unknown receiver query alias apply', 'detached or bound raw query'],
  ['unknown receiver query alias bind', 'detached or bound raw query'],
  ['unknown receiver reset query', 'raw query bypass'],
  ['unknown receiver Kysely destructuring', 'detached or bound database method'],
  ['unknown receiver computed Kysely destructuring', 'detached or bound database method'],
  ['unknown receiver Kysely join destructuring', 'detached or bound database method'],
  ['parenthesized raw builder', 'raw query bypass'],
  ['detached unknown raw builder', 'detached or bound database method'],
  ['bound unknown raw builder', 'detached or bound database method'],
  ['database alias response stream disguise', 'detached or bound database method'],
  ['top-level scheduler', 'unowned database or scheduler site'],
  ['direct setImmediate scheduler', 'worker schedulers'],
  ['direct queueMicrotask scheduler', 'worker schedulers'],
  ['direct nextTick scheduler', 'worker schedulers'],
  ['direct subscription worker', 'worker schedulers'],
  ['direct async iterator worker', 'worker schedulers'],
  ['direct while worker loop', 'worker schedulers'],
  ['scheduler alias', 'worker schedulers'],
  ['imported scheduler alias', 'worker schedulers'],
  ['bare timer named import', 'worker schedulers'],
  ['bare timer namespace import', 'worker schedulers'],
  ['destructured scheduler alias', 'worker schedulers'],
  ['parameter-destructured scheduler alias', 'worker schedulers'],
  ['parameter-destructured scheduler spread alias', 'worker schedulers'],
  ['parameter-rest scheduler namespace', 'worker schedulers'],
  ['bound scheduler alias', 'worker schedulers'],
  ['global scheduler property', 'worker schedulers'],
  ['global scheduler property alias', 'worker schedulers'],
  ['global scheduler namespace alias', 'worker schedulers'],
  ['setup initializer local alias', 'aliased or indirect setup initializer'],
  ['setup initializer assignment alias', 'aliased or indirect setup initializer'],
  ['setup initializer property assignment', 'aliased or indirect setup initializer'],
  ['setup initializer binding default', 'aliased or indirect setup initializer'],
  ['setup initializer parameter default', 'aliased or indirect setup initializer'],
  ['setup initializer array parameter', 'aliased or indirect setup initializer'],
  ['setup initializer parameter array-rest', 'aliased or indirect setup initializer'],
  ['setup initializer variable array-rest', 'aliased or indirect setup initializer'],
  ['setup initializer inline-spread array-rest', 'aliased or indirect setup initializer'],
  ['setup initializer object parameter', 'aliased or indirect setup initializer'],
  ['setup initializer named-spread parameter', 'aliased or indirect setup initializer'],
  ['setup initializer object-rest parameter', 'aliased or indirect setup initializer'],
  ['setup initializer object-rest spread parameter', 'aliased or indirect setup initializer'],
  ['setup initializer call form', 'aliased or indirect setup initializer'],
  ['setup initializer apply form', 'aliased or indirect setup initializer'],
  ['setup initializer bind form', 'aliased or indirect setup initializer'],
  ['setup initializer re-export', 're-exported setup initializer'],
  ['scheduler direct re-export', 'exported scheduler alias'],
  ['scheduler local alias export', 'exported scheduler alias'],
  ['scheduler exported binding pattern', 'exported scheduler alias'],
  ['scheduler default bound export', 'exported scheduler alias'],
  ['scheduler exported array binding', 'exported scheduler alias'],
  ['scheduler exported binding default', 'exported scheduler alias'],
  ['scheduler parameter default', 'worker schedulers'],
  ['scheduler array parameter', 'worker schedulers'],
  ['scheduler parameter array-rest', 'worker schedulers'],
  ['scheduler variable array-rest', 'worker schedulers'],
  ['scheduler inline-spread array-rest', 'worker schedulers'],
  ['scheduler call form', 'worker schedulers'],
  ['scheduler apply form', 'worker schedulers'],
  ['recursive Promise worker', 'worker schedulers'],
  ['aliased recursive Promise worker', 'worker schedulers'],
  ['unregistered workspace package', 'package manifests'],
  ['registered workspace worker source', 'worker schedulers'],
  ['unsupported workspace package pattern', 'workspace package pattern'],
  ['M0 table profile reassignment', 'M0 table differs: users'],
  ['M0 profile tuple reassignment', 'M0 profile differs: actor-runtime'],
  ['M0 table family retirement', 'M0 table differs: users'],
  ['M0 module root expansion', 'M0 module differs: access'],
  ['unknown table family', 'invalid table family: synthetic_rows'],
  ['table-only family retirement', 'deferred state contradicts reports'],
  ['unexecuted worker evidence case', 'evidence has no executable anchor'],
  ['unexecuted positive-dispatcher evidence', 'evidence has no executable anchor'],
  ['report consumer registered as foundation', 'database consumers'],
  ['ambiguous consumer identity', 'ambiguous consumer identity'],
  ['unbounded do loop', 'worker schedulers'],
  ['unbounded true-for loop', 'worker schedulers'],
  ['file-root prefix consumer', 'consumer belongs to the wrong module'],
  ['consumer family hidden from Markdown', 'human tables table differs'],
  ['extra plain-cell Markdown row', 'human tables table differs'],
  ['duplicate Markdown registry block', 'human tables table differs'],
  ['extra Markdown end marker before its start', 'human tables table differs'],
]);

test('reviewed read-cost builders preserve strict table and CTE boundaries', async () => {
  const selected = new Set([
    'allocation unregistered relation',
    'allocation dynamic relation',
    'shadowed CTE callback receiver',
    'debt CTE receiver drift',
    'page CTE receiver drift',
    'import CTE receiver drift',
    'inline join unregistered relation',
    'inline join dynamic relation',
    'unknown query alias',
    'reviewed query tenant drift',
    'reviewed journal tenant join drift',
    'reviewed CTE callback drift',
    'hidden physical table in CTE callback',
    'CTE name from a separate receiver',
    'CTE name outside the reviewed owner',
  ]);
  for (const [name, mutate] of falseGreenMutations.filter(([name]) => selected.has(name))) {
    const root = await fixture();
    try {
      await mutate(root);
      const result = spawnSync(process.execPath, [CHECKER], {
        cwd: root,
        encoding: 'utf8',
        env: { ...process.env, VALTALLY_COMPOSE_MODEL: JSON.stringify(COMPOSE) },
      });
      assertRejected(result, name, falseGreenDiagnostics.get(name));
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }
});

test('isolated false-green mutations are rejected independently', async (context) => {
  for (const [name, mutate] of falseGreenMutations) {
    await context.test(name, async () => {
      const root = await fixture();
      const state = { compose: JSON.parse(JSON.stringify(COMPOSE)) };
      try {
        await mutate(root, state);
        const result = spawnSync(process.execPath, [CHECKER], {
          cwd: root,
          encoding: 'utf8',
          env: { ...process.env, VALTALLY_COMPOSE_MODEL: JSON.stringify(state.compose) },
        });
        const expected = falseGreenDiagnostics.get(name);
        assert.ok(expected, `missing expected diagnostic for ${name}`);
        assertRejected(result, name, expected);
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    });
  }
});

test('ordinary query data and generated-client option shapes stay outside the boundary', async () => {
  const root = await fixture();
  try {
    await writeFile(
      path.join(root, 'apps/server/src/access/synthetic-callback.ts'),
      `export function schedule(run: () => void) { run(); }
`,
    );
    await writeFile(
      path.join(root, 'apps/server/src/access/synthetic-nondatabase.ts'),
      `import { maintainSetupAuthority } from './setup-authority.js';
import { schedule as importedSchedule } from './synthetic-callback.js';
declare const request: { query(name: string): unknown; queryValues: Record<string, string> };
declare const options: { query?: unknown; request?: unknown } | undefined;
declare const searchParams: { from(value: string): string };
declare const response: { raw(value: string): string };
declare const parameterOptions: { query(name: string): unknown; request?: unknown };
declare const genericSource: { from(value: string): string; raw(value: string): string };
declare const ui: { schedule(run: () => void): void };
declare const reply: { raw: { once(event: 'finish', callback: () => void): void } };
export function notifyAfterResponse(run: () => void) { reply.raw.once('finish', () => run()); }
export function readRequest() {
  const query = request.queryValues;
  const { query: queryOptions, request: requestOptions } = options ?? {};
  const { from } = searchParams; const { raw } = response;
  void query['limit']; void queryOptions; void requestOptions;
  from('next'); raw('body');
  request.query('limit'); (request.query)('limit');
  return (request['query'])('limit');
}
export function readOptions({ query, request } = parameterOptions) {
  void request; return query('limit');
}
export function view({ from, raw } = genericSource) { from('next'); return raw('body'); }
export function startUi(run: () => void, { schedule } = ui) { schedule(run); }
export function startSafe({ second } = { second: () => undefined }) { second(); }
export function startRestUi(run: () => void, { ...copy } = ui) { copy.schedule(run); }
export function startRestSafe({ ...copy } = { second: () => undefined }) { copy.second(); }
export function startRestSpreadSafe({ ...copy } = { ...{ second: () => undefined } }) { copy.second(); }
export function startNamedSpreadSafe({ second } = { ...{ second: () => undefined } }) { second(); }
export function startSchedulerSpreadSafe(run: () => void, { schedule } = { ...{ schedule: (callback: () => void) => callback() } }) { schedule(run); }
export function startOverrideSafe({ second } = { ...{ second: maintainSetupAuthority }, second: () => undefined }) { second(); }
export function startArrayRestSafe(run: () => void, [...[schedule]] = [(callback: () => void) => callback()]) { schedule(run); }
export function startArrayRestSpreadSafe(run: () => void) { const [...[schedule]] = [...([(callback: () => void) => callback()] as const)]; schedule(run); }
export function startImportedSafe(run: () => void) { importedSchedule(run); }
`,
    );
    const result = spawnSync(process.execPath, [CHECKER], {
      cwd: root,
      encoding: 'utf8',
      env: { ...process.env, VALTALLY_COMPOSE_MODEL: JSON.stringify(COMPOSE) },
    });
    assert.deepEqual(
      { status: result.status, stdout: result.stdout, stderr: result.stderr },
      { status: 0, stdout: '', stderr: '' },
      'ordinary query or generated-client source rejected',
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('a finite Promise continuation stays outside the worker boundary', async () => {
  const root = await fixture();
  try {
    await writeFile(
      path.join(root, 'apps/server/src/access/synthetic-finite-promise.ts'),
      `function preload() { return undefined; }
export function load(promise: Promise<void>) { return promise.then(() => preload()); }
`,
    );
    const result = spawnSync(process.execPath, [CHECKER], {
      cwd: root,
      encoding: 'utf8',
      env: { ...process.env, VALTALLY_COMPOSE_MODEL: JSON.stringify(COMPOSE) },
    });
    assert.deepEqual(
      { status: result.status, stdout: result.stdout, stderr: result.stderr },
      { status: 0, stdout: '', stderr: '' },
      'finite Promise source rejected',
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('reviewed analysis CTEs stay bound to their defining receiver and source', async () => {
  const file = 'apps/server/src/ledger/reports.ts';
  const cases = [
    [
      'physical relation',
      async (root) => {
        await replaceRequired(
          root,
          file,
          ".selectFrom('analysis_flows as flow')",
          ".selectFrom('synthetic_unregistered as flow')",
        );
        await repinReviewedQuery(root, 'ledger/reports.ts', 'readAnalysisFlows');
      },
      'unregistered table',
    ],
    [
      'separate receiver',
      async (root) => {
        await replaceRequired(
          root,
          file,
          'const flows = aggregateReportCells(',
          "const rogue = trx.selectFrom('analysis_flows');\n  const flows = aggregateReportCells(",
        );
        await repinReviewedQuery(root, 'ledger/reports.ts', 'readAnalysisFlows');
      },
      'unregistered table',
    ],
    [
      'changed source',
      (root) => replaceRequired(root, file, ".orderBy('flow.date')", ".orderBy('flow.asset_id')"),
      'reviewed query owner changed',
    ],
  ];
  for (const [name, mutate, diagnostic] of cases) {
    const root = await fixture();
    try {
      await mutate(root);
      const result = spawnSync(process.execPath, [CHECKER], {
        cwd: root,
        encoding: 'utf8',
        env: { ...process.env, VALTALLY_COMPOSE_MODEL: JSON.stringify(COMPOSE) },
      });
      assertRejected(result, name, diagnostic);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }
});
