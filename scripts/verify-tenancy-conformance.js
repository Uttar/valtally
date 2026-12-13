import { readFile, readdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';

import ts from 'typescript';

const REGISTRY = 'docs/engineering/tenancy-conformance.json';
const RECORD = 'docs/engineering/tenancy-conformance.md';
const OPERATIONS = new Map([
  ['deleteFrom', 'delete'],
  ['insertInto', 'insert'],
  ['mergeInto', 'insert'],
  ['replaceInto', 'insert'],
  ['selectFrom', 'read'],
  ['updateTable', 'update'],
]);
const JOINS = new Set([
  'crossJoin',
  'crossJoinLateral',
  'fullJoin',
  'innerJoin',
  'innerJoinLateral',
  'leftJoin',
  'leftJoinLateral',
  'rightJoin',
]);
const TABLE_METHODS = new Set([...OPERATIONS.keys(), ...JOINS, 'from', 'using']);
const DATABASE_METHODS = new Set([...TABLE_METHODS, 'executeQuery', 'raw']);
const DATABASE_NAMES = new Set(['client', 'connection', 'database', 'db', 'pool', 'trx']);
const SCHEDULERS = new Map([
  ['queueMicrotask', 'microtask'],
  ['setImmediate', 'setImmediate'],
  ['setInterval', 'setInterval'],
]);
const FINITE_SITE_OWNERS = new Set([
  'apps/web/src/i18n/money.tsx#MoneyField|microtask',
  'apps/web/src/plugins/enable-banking/history.tsx#BankHistory|setInterval',
  'apps/web/src/plugins/server-integrations/view.tsx#ServerIntegrations|setInterval',
  'ledger/account-activity-deletion.ts#deleteAccountActivity|unbounded-loop',
  'ingestion/banking/worker.ts#tick|async-iterator',
  'ingestion/crypto/worker.ts#tick|async-iterator',
  'plugins/calendar/worker.ts#tick|async-iterator',
  'apps/agent/src/valtally/scripts/import-runner.ts#main|unbounded-loop',
]);
// Query aliases, CTEs and helper-rooted joins require these exact reviewed bodies.
// Physical table calls inside it still undergo the normal consumer traversal.
const REVIEWED_QUERY_OWNERS = new Set([
  'ledger/workspace.ts#currentOperations',
  'ledger/workspace.ts#readSummary',
  'ledger/projection-contributions.ts#canonicalReportPostings',
  'ledger/projection-contributions.ts#readProjectionContributions',
  'ledger/reports.ts#readAnalysisFlows',
  'ledger/reports.ts#readAnalysisTagExpenses',
  'ledger/reports.ts#readReportAmountKeys',
  'ledger/reports.ts#aggregateReportCells',
  'ledger/workspace.ts#readJournal',
  'ledger/debt-positions.ts#readDebtPositions',
  'ledger/journal-page.ts#readJournalPageRelations',
  'ledger/import-batch.ts#bankHistoryMatches',
]);
const TIMER_MODULES = new Set(['node:timers', 'timers']);
const TABLE_SQL =
  /\b(?:copy|delete|from|insert|into|join|merge|replace|select|table|truncate|update|using)\b/iu;
const SQL_COMMANDS = new Set(
  'abort|alter|analyze|begin|call|checkpoint|close|cluster|comment|commit|copy|create|deallocate|declare|delete|discard|do|drop|end|execute|explain|fetch|grant|import|insert|listen|load|lock|merge|move|notify|prepare|reassign|refresh|reindex|release|reset|revoke|rollback|savepoint|select|set|show|start|table|truncate|unlisten|update|vacuum|values|with'.split(
    '|',
  ),
);
const FAMILY_OWNER = 'introducing slice; final cross-space coverage';
const OBLIGATIONS = new Map(
  'ledger|budgeting|debts|reconciliation|reports|imports|audit resources|command idempotency and replay|PAT scope behavior|webhook data and delivery'
    .split('|')
    .map((family) => [family, ['family-concrete', FAMILY_OWNER]]),
);
OBLIGATIONS.set('background jobs', [
  'worker-concrete',
  'first worker slice; final cross-space coverage',
]);
OBLIGATIONS.set('positive dispatcher claim metadata grant', [
  'positive-dispatcher-claim-evidence',
  'dispatcher and handler integration',
]);
OBLIGATIONS.set('handler ownership recheck', [
  'handler-ownership-recheck-evidence',
  'dispatcher and handler integration',
]);
const EXECUTABLE_CASE_IDS = new Set(
  'actor-context-isolation|catalog-exact|cross-space-join-isolation|dispatcher-read-denial|profile-controls|repository-context-reuse|space-context-isolation'.split(
    '|',
  ),
);
const M0_MODULE_REQUIREMENTS = new Map(
  [
    'migration|migration runner|migration/',
    'access|Spaces & Access|access/|tenancy.ts',
    'assets|Assets & Valuation|assets/',
  ].map((raw) => {
    const [id, ...module] = raw.split('|');
    return [id, module];
  }),
);
const M0_PROFILE_REQUIREMENTS = new Map(
  [
    'migration-ledger|migration|infrastructure|not-space-owned|not-applicable|none',
    'actor-runtime|access|actor-scoped|not-space-owned|not-applicable|none',
    'actor-session|access|actor-scoped|not-space-owned|not-applicable|none',
    'instance-singleton|access|instance-scoped|not-space-owned|not-applicable|none',
    'instance-digested-subjects|access|instance-scoped|not-space-owned|not-applicable|none',
    'space-root|access|space root|space-identity:id|required|space',
    'space-owned|assets|space-owned|space-owned:financial_space_id+composite-id|required|space',
    'space-owned-actor-discovery|access|space-owned|space-owned:financial_space_id+composite-id|required|space-or-own-actor-read',
    'actor-preference|access|actor-scoped|not-space-owned|not-applicable|actor-query',
  ].map((raw) => {
    const [id, ...profile] = raw.split('|');
    return [id, profile];
  }),
);
const M0_TABLE_REQUIREMENTS = new Map(
  [
    'schema_migrations|migration-ledger|catalog-exact|profile-controls|dispatcher-read-denial',
    'users|actor-runtime|catalog-exact|profile-controls|dispatcher-read-denial',
    'sessions|actor-session|catalog-exact|profile-controls|dispatcher-read-denial|cross-space-join-isolation',
    'setup_secrets|instance-singleton|catalog-exact|profile-controls|dispatcher-read-denial',
    'login_throttle|instance-digested-subjects|catalog-exact|profile-controls|dispatcher-read-denial',
    'financial_spaces|space-root|catalog-exact|profile-controls|dispatcher-read-denial|space-context-isolation|cross-space-join-isolation',
    'assets|space-owned|catalog-exact|profile-controls|dispatcher-read-denial|space-context-isolation|cross-space-join-isolation|repository-context-reuse',
    'financial_space_members|space-owned-actor-discovery|catalog-exact|profile-controls|dispatcher-read-denial|space-context-isolation|actor-context-isolation|cross-space-join-isolation',
    'user_preferences|actor-preference|catalog-exact|profile-controls|dispatcher-read-denial',
  ].map((raw) => {
    const [table, profile, ...cases] = raw.split('|');
    return [table, { profile, family: 'foundation', cases }];
  }),
);
const M0_CONSUMER_FILES = new Set([
  'access/preferences.ts',
  'access/service.ts',
  'access/sessions.ts',
  'access/setup-authority.ts',
  'access/spaces.ts',
  'access/throttle.ts',
  'assets/service.ts',
  'migration/runner.ts',
]);
const EVIDENCE_ANCHORS = new Map([
  [
    'shared-market-worker',
    {
      family: 'background jobs',
      owner: 'assets/market-worker.ts#startMarketRefreshWorker',
      caseId: 'shared-market-worker-claims',
    },
  ],
  [
    'account-erasure-worker',
    {
      family: 'background jobs',
      owner: 'access/account-deletion.ts#startAccountDeletionWorker',
      caseId: 'account-erasure-worker-tenant-isolation',
    },
  ],
  [
    'crypto-sync-worker',
    {
      family: 'background jobs',
      owner: 'ingestion/crypto/worker.ts#startCryptoSyncWorker',
      caseId: 'crypto-sync-worker-tenant-isolation',
    },
  ],
  [
    'calendar-worker',
    {
      family: 'background jobs',
      owner: 'plugins/calendar/worker.ts#startScheduleWorker',
      caseId: 'scheduled-worker-tenant-isolation',
    },
  ],
  [
    'bank-sync-worker',
    {
      family: 'background jobs',
      owner: 'ingestion/banking/worker.ts#startBankSyncWorker',
      caseId: 'bank-sync-worker-tenant-isolation',
    },
  ],
]);
const RECORD_HEADERS = new Map([
  [
    'tables',
    [
      '| Table | Owning module | Profile | Family | Scope | Registered consumer identities | Space ownership key | `FORCE RLS` | Required context | Executable PostgreSQL case IDs |',
      '|---|---|---|---|---|---|---|---|---|---|',
    ],
  ],
  [
    'workers',
    [
      '| Job, claim, or handler path existing through M0 | Count | Family | Conformance result |',
      '|---|---:|---|---|',
    ],
  ],
  [
    'deferred',
    [
      '| Family or claim | Status through M0 | Owning obligation | Retirement predicate |',
      '|---|---|---|---|',
    ],
  ],
]);

function fail(message) {
  throw new Error(message);
}

function strings(value, label, minimum = 0) {
  if (
    !Array.isArray(value) ||
    value.length < minimum ||
    value.some((entry) => typeof entry !== 'string' || entry.trim() !== entry || !entry)
  ) {
    fail(`${label} must contain ${minimum} or more trimmed strings`);
  }
  return value;
}

function parts(value, count, label, allowBlank = false) {
  if (typeof value !== 'string' || value.trim() !== value) fail(`invalid ${label}`);
  const fields = value.split('|');
  if (fields.length !== count || (!allowBlank && fields.some((field) => !field))) {
    fail(`${label} must have ${count} fields`);
  }
  return fields;
}

function unique(values, label) {
  if (new Set(values).size !== values.length) fail(`${label} contains a duplicate`);
}

function uniqueBy(values, select, label) {
  unique(values.map(select), label);
}

function site(value, label) {
  const match = /^([^#]+)#([A-Za-z_$][A-Za-z0-9_$]*)$/u.exec(value);
  if (!match) fail(`${label} must be path#symbol`);
  return { path: match[1], symbol: match[2], value };
}

function equalSets(actual, expected, label) {
  const left = new Set(actual);
  const right = new Set(expected);
  const missing = [...right].filter((value) => !left.has(value)).map((value) => `stale:${value}`);
  const extra = [...left].filter((value) => !right.has(value)).map((value) => `missing:${value}`);
  if (missing.length || extra.length) fail(`${label}: ${[...extra, ...missing].sort().join(' ')}`);
}

async function json(file) {
  return JSON.parse(await readFile(file, 'utf8'));
}

function normalizeModules(value) {
  const modules = new Map(
    Object.entries(value).map(([id, raw]) => {
      strings(raw, `module ${id}`, 2);
      const [name, ...roots] = raw;
      unique(roots, `roots for module ${id}`);
      return [id, [name, ...roots]];
    }),
  );
  unique(
    [...modules.values()].flatMap(([, ...roots]) => roots),
    'module roots',
  );
  return modules;
}

function sourceFamily(source) {
  const families = [...source.matchAll(/^\/\/ tenancy-family: (.+)$/gmu)].map((match) => match[1]);
  if (
    families.length > 1 ||
    (families[0] !== undefined && families[0] !== 'foundation' && !OBLIGATIONS.has(families[0]))
  ) {
    fail('invalid tenancy family marker');
  }
  return families[0];
}

async function workspaceLayout() {
  const workspace = await readFile('pnpm-workspace.yaml', 'utf8');
  const block = /^packages:[ \t]*\n((?:[ \t]+-[ \t]+[^\n]+(?:\n|$))*)/mu.exec(workspace);
  const patterns = (block?.[1] ?? '')
    .split('\n')
    .map((line) => /^[ \t]+-[ \t]+(.+)$/u.exec(line)?.[1]?.replace(/^['"]|['"]$/gu, ''))
    .filter((entry) => entry !== undefined);
  if (patterns.length !== 1 || patterns[0] !== 'apps/*')
    fail('workspace package pattern is unsupported');
  const packages = (await readdir('apps', { withFileTypes: true }))
    .filter((entry) => entry.isDirectory())
    .map((entry) => `apps/${entry.name}`)
    .sort();
  return {
    manifests: ['package.json', ...packages.map((root) => `${root}/package.json`)],
    sourceRoots: packages.map((root) => ({ root: `${root}/src`, server: root === 'apps/server' })),
  };
}

function checkRegistryAnchors(modules, profiles, tables, consumers, evidence) {
  for (const [id, expected] of M0_MODULE_REQUIREMENTS) {
    if (JSON.stringify(modules.get(id)) !== JSON.stringify(expected)) {
      fail(`M0 module differs: ${id}`);
    }
  }
  for (const [id, expected] of M0_PROFILE_REQUIREMENTS) {
    if (JSON.stringify(profiles.get(id)) !== JSON.stringify(expected)) {
      fail(`M0 profile differs: ${id}`);
    }
  }
  for (const [name, expected] of M0_TABLE_REQUIREMENTS) {
    const actual = tables.get(name);
    if (
      !actual ||
      actual.profile !== expected.profile ||
      actual.family !== expected.family ||
      expected.cases.some((caseId) => !actual.cases.includes(caseId))
    ) {
      fail(`M0 table differs: ${name}`);
    }
  }
  for (const table of tables.values()) {
    for (const caseId of table.cases) {
      if (!EXECUTABLE_CASE_IDS.has(caseId)) fail(`case has no executable anchor: ${caseId}`);
    }
  }
  for (const consumer of consumers) {
    if (M0_CONSUMER_FILES.has(consumer.path) && consumer.family !== 'foundation') {
      fail(`M0 consumer family differs: ${consumer.path}`);
    }
  }
  for (const [id, proof] of evidence) {
    const expected = EVIDENCE_ANCHORS.get(id);
    if (!expected || JSON.stringify(proof) !== JSON.stringify(expected)) {
      fail(`evidence has no executable anchor: ${id}`);
    }
  }
  for (const id of EVIDENCE_ANCHORS.keys()) {
    if (!evidence.has(id)) fail(`executable evidence is missing: ${id}`);
  }
}

function expectedRows(registry) {
  const tables = [...registry.tables.values()].map((table) => {
    const [moduleId, scope, ownership, forceRls, context] = registry.profiles.get(table.profile);
    const [moduleName] = registry.modules.get(moduleId);
    const consumers = registry.consumers
      .filter((entry) => entry.table === table.name)
      .map((entry) => `\`${entry.path}#${entry.symbol}\` (${entry.operation}; \`${entry.family}\`)`)
      .join('; ');
    return `| \`${table.name}\` | ${moduleName} | \`${table.profile}\` | \`${table.family}\` | ${scope} | ${consumers} | \`${ownership}\` | \`${forceRls}\` | \`${context}\` | ${table.cases.map((id) => `\`${id}\``).join('; ')} |`;
  });
  const workers = registry.workers.count
    ? registry.workers.entries.map(
        (entry) =>
          `| \`${entry.path}#${entry.symbol}\` | 1 | \`${entry.family}\` | \`${entry.evidence}\` |`,
      )
    : [`| none | 0 | \`not-applicable\` | \`${registry.workers.result}\` |`];
  const deferred = registry.deferred.map(
    (entry) =>
      `| \`${entry.family}\` | not yet existent | ${entry.owner} | \`${entry.predicate}\` |`,
  );
  return { tables, workers, deferred };
}

async function checkRecord(registry) {
  const markdown = await readFile(RECORD, 'utf8');
  for (const [name, rows] of Object.entries(expectedRows(registry))) {
    const start = `<!-- tenancy-registry:${name}:start -->`;
    const end = `<!-- tenancy-registry:${name}:end -->`;
    const offset = markdown.indexOf(start);
    const finish = markdown.indexOf(end, offset + start.length);
    const duplicate = markdown.split(start).length !== 2 || markdown.split(end).length !== 2;
    const actual =
      offset >= 0 && finish > offset ? markdown.slice(offset + start.length, finish).trim() : '';
    const expected = [...RECORD_HEADERS.get(name), ...rows].join('\n');
    if (offset < 0 || finish < offset || duplicate || actual !== expected) {
      fail(`human ${name} table differs from the registry`);
    }
  }
}

async function loadRegistry() {
  const value = await json(REGISTRY);
  if (value.version !== 2) fail('registry version must be 2');

  const modules = normalizeModules(value.modules);
  const profiles = new Map(Object.entries(value.profiles));
  for (const [id, raw] of profiles) {
    strings(raw, `profile ${id}`, 5);
    if (raw.length !== 5 || !modules.has(raw[0])) fail(`invalid profile ${id}`);
  }
  const tables = new Map(
    Object.entries(value.tables).map(([name, raw]) => {
      const [profile, family, ...cases] = strings(raw, `table ${name}`, 3);
      if (!/^[a-z_][a-z0-9_]*$/u.test(name) || !profiles.has(profile)) {
        fail(`invalid table ${name}`);
      }
      if (family !== 'foundation' && !OBLIGATIONS.has(family)) {
        fail(`invalid table family: ${name}`);
      }
      unique(cases, `live cases for ${name}`);
      return [name, { name, profile, family, cases }];
    }),
  );
  const consumers = strings(value.consumers, 'consumers').map((raw, index) => {
    const [table, owner, operation, family] = parts(raw, 4, `consumer ${index}`);
    const ownerSite = site(owner, `consumer ${index}`);
    const tableEntry = tables.get(table);
    if (
      !tableEntry ||
      !new Set(OPERATIONS.values()).has(operation) ||
      (family !== 'foundation' && !OBLIGATIONS.has(family))
    )
      fail(`invalid consumer ${raw}`);
    const [moduleId] = profiles.get(tableEntry.profile);
    // Read composition is allowed by the module contract; mutations remain
    // confined to the owning module. Every read still has an exact registry tuple.
    const moduleRoots =
      operation === 'read'
        ? [...modules.values()].flatMap(([, ...roots]) => roots)
        : modules.get(moduleId).slice(1);
    if (
      !moduleRoots.some((root) =>
        root.endsWith('/') ? ownerSite.path.startsWith(root) : ownerSite.path === root,
      )
    ) {
      fail(`consumer belongs to the wrong module: ${raw}`);
    }
    return { raw, key: raw, table, operation, family, ...ownerSite };
  });
  uniqueBy(consumers, ({ key }) => key, 'consumer identities');

  unique(strings(value.rawControls, 'raw controls', 1), 'raw controls');
  const rawControls = new Set(value.rawControls);
  unique(strings(value.queryOwners, 'query owners'), 'query owners');
  const queryOwners = new Set(value.queryOwners);
  for (const entry of queryOwners) {
    const divider = entry.lastIndexOf('|');
    if (
      !REVIEWED_QUERY_OWNERS.has(entry.slice(0, divider)) ||
      !/^[a-f0-9]{64}$/u.test(entry.slice(divider + 1))
    ) {
      fail(`invalid query owner: ${entry}`);
    }
  }
  unique(strings(value.boundedTimers, 'bounded timers'), 'bounded timers');
  const boundedTimers = new Set(value.boundedTimers);
  unique(strings(value.finiteSites, 'finite sites'), 'finite sites');
  const finiteSites = new Set(value.finiteSites);
  for (const entry of finiteSites) {
    const divider = entry.lastIndexOf('|');
    if (
      !FINITE_SITE_OWNERS.has(entry.slice(0, divider)) ||
      !/^[a-f0-9]{64}$/u.test(entry.slice(divider + 1))
    )
      fail(`invalid finite site: ${entry}`);
  }

  const processValue = value.process;
  const commandRows = strings(processValue.commands, 'commands', 1).map((raw, index) =>
    parts(raw, 2, `command ${index}`),
  );
  if (commandRows.some(([, kind]) => !['foreground', 'one-shot', 'worker'].includes(kind))) {
    fail('invalid command kind');
  }
  uniqueBy(commandRows, ([name]) => name, 'commands');
  const commands = new Map(commandRows);
  const packages = new Map(
    Object.entries(processValue.packages).map(([file, scripts]) => [
      file,
      strings(scripts, `scripts for ${file}`),
    ]),
  );
  const docker = strings(processValue.docker, 'Docker process', 3);
  if (docker.indexOf('--') < 1 || docker.indexOf('--') === docker.length - 1) {
    fail('Docker process requires --');
  }
  const compose = strings(processValue.compose, 'Compose processes', 1).map((raw, index) => {
    const [name, command] = parts(raw, 2, `Compose process ${index}`, true);
    if (!name || (command && !commands.has(command))) fail(`invalid Compose process ${raw}`);
    return { name, command };
  });
  uniqueBy(compose, ({ name }) => name, 'Compose services');
  const retry = strings(processValue.retry, 'setup retry', 2).map((raw, index) =>
    site(raw, `setup retry ${index}`),
  );
  if (retry.length !== 2) fail('setup retry must have two sites');

  const workerValue = value.workers;
  if (Object.keys(workerValue).sort().join('|') !== 'count|entries|result') {
    fail('worker fields differ');
  }
  const workerEntries = strings(workerValue.entries, 'worker entries').map((raw, index) => {
    const [owner, mechanism, family, evidence] = parts(raw, 4, `worker ${index}`);
    if (family !== 'foundation' && !OBLIGATIONS.has(family)) {
      fail(`invalid worker family: ${family}`);
    }
    return { raw, mechanism, family, evidence, ...site(owner, `worker ${index}`) };
  });
  uniqueBy(workerEntries, ({ value: owner }) => owner, 'worker paths');
  if (!Number.isInteger(workerValue.count) || workerValue.count !== workerEntries.length) {
    fail('worker count differs from entries');
  }
  const result = workerValue.count ? 'worker-conformance-evidence' : 'dispatcher-default-deny-only';
  if (workerValue.result !== result) fail('worker result contradicts its entries');

  const evidenceRows = strings(value.evidence, 'evidence');
  const evidence = new Map(
    evidenceRows.map((raw, index) => {
      const [id, family, owner, caseId] = parts(raw, 4, `evidence ${index}`);
      site(owner, `evidence ${index}`);
      return [id, { family, owner, caseId }];
    }),
  );
  if (evidence.size !== evidenceRows.length) fail('evidence ids contain a duplicate');
  checkRegistryAnchors(modules, profiles, tables, consumers, evidence);
  for (const worker of workerEntries) {
    const proof = evidence.get(worker.evidence);
    const command = worker.path === 'main.ts' ? commands.get(worker.symbol) : undefined;
    if (
      !proof ||
      proof.family !== worker.family ||
      proof.owner !== worker.value ||
      (worker.mechanism === 'command') !== (command === 'worker')
    ) {
      fail(`worker evidence differs: ${worker.value}`);
    }
  }
  equalSets(
    [...commands].filter(([, kind]) => kind === 'worker').map(([command]) => command),
    workerEntries.filter(({ mechanism }) => mechanism === 'command').map(({ symbol }) => symbol),
    'worker commands',
  );
  const deferred = strings(value.deferred, 'deferred obligations').map((raw, index) => {
    const [family, predicate, owner] = parts(raw, 3, `deferred ${index}`);
    return { raw, family, predicate, owner };
  });
  uniqueBy(deferred, ({ family }) => family, 'deferred families');
  const tableFamilies = new Set([...tables.values()].map(({ family }) => family));
  const consumerFamilies = new Set(consumers.map(({ family }) => family));
  const evidenceIds = new Set(evidence.keys());
  for (const [family, [predicate, owner]] of OBLIGATIONS) {
    const rows = deferred.filter((entry) => entry.family === family);
    const retired =
      predicate === 'family-concrete'
        ? tableFamilies.has(family) && consumerFamilies.has(family)
        : predicate === 'worker-concrete'
          ? workerEntries.some((entry) => entry.family === family)
          : evidenceIds.has(predicate);
    if (rows.length !== (retired ? 0 : 1)) fail(`deferred state contradicts ${family}`);
    if (!retired && rows[0].raw !== `${family}|${predicate}|${owner}`) {
      fail(`deferred contract is not exact: ${family}`);
    }
  }
  if (deferred.some(({ family }) => !OBLIGATIONS.has(family))) {
    fail('unknown deferred obligation');
  }
  for (const [id, proof] of evidence) {
    const claim = [...OBLIGATIONS].find(([, [predicate]]) => predicate === id);
    const worker = workerEntries.find(({ evidence: workerEvidence }) => workerEvidence === id);
    if ((!claim && !worker) || (claim && claim[0] !== proof.family)) {
      fail(`unknown or mismatched evidence: ${id}`);
    }
  }

  return {
    modules,
    profiles,
    tables,
    consumers,
    rawControls,
    queryOwners,
    boundedTimers,
    finiteSites,
    process: { commands, packages, docker, compose, retry },
    workers: { count: workerValue.count, result: workerValue.result, entries: workerEntries },
    deferred,
  };
}

async function sourceFiles({ root, server }) {
  let files;
  try {
    files = await readdir(root, { recursive: true });
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return [];
    throw error;
  }
  return files
    .filter(
      (file) =>
        (file.endsWith('.ts') || file.endsWith('.tsx')) &&
        !file.endsWith('.d.ts') &&
        !/\.test\.tsx?$/u.test(file),
    )
    .sort()
    .map((file) => ({
      file: path.join(root, file),
      relative: (server ? file : path.join(root, file)).split(path.sep).join('/'),
    }));
}

function ownerDeclaration(node, sourceFile, required = true, includeVariables = false) {
  for (let current = node.parent; current && current !== sourceFile; current = current.parent) {
    if ((ts.isFunctionDeclaration(current) || ts.isMethodDeclaration(current)) && current.name) {
      return current;
    }
    if (
      includeVariables &&
      ts.isVariableDeclaration(current) &&
      ts.isIdentifier(current.name) &&
      current.initializer &&
      (ts.isArrowFunction(current.initializer) || ts.isFunctionExpression(current.initializer))
    ) {
      return current;
    }
  }
  if (required) fail(`unowned database or scheduler site in ${sourceFile.fileName}`);
}

function owner(node, sourceFile) {
  return ownerDeclaration(node, sourceFile).name.getText(sourceFile).replaceAll(/['"]/gu, '');
}

function relations(argument, relative) {
  if (ts.isStringLiteralLike(argument)) {
    const match = /^(?:public\.)?([a-z_][a-z0-9_]*)(?:\s+as\s+\w+)?$/iu.exec(argument.text.trim());
    if (!match) fail(`noncanonical table reference in ${relative}`);
    return [match[1]];
  }
  if (ts.isArrayLiteralExpression(argument)) {
    return argument.elements.flatMap((element) => relations(element, relative));
  }
  // Joined subqueries, direct or lateral, retain literal table registration
  // through normal traversal of the query expression, rather than its alias.
  if (ts.isArrowFunction(argument) && rootTable(argument.body, relative)) return [];
  if (ts.isCallExpression(argument) && rootTable(argument, relative)) return [];
  fail(`dynamic table reference in ${relative}`);
}

function rootTable(call, relative) {
  let current = call;
  while (ts.isCallExpression(current) && ts.isPropertyAccessExpression(current.expression)) {
    if (OPERATIONS.has(current.expression.name.text)) {
      return relations(current.arguments[0], relative)[0];
    }
    current = current.expression.expression;
  }
}

function containingTable(node, relative) {
  for (let current = node.parent; current; current = current.parent) {
    if (ts.isCallExpression(current)) {
      const table = rootTable(current, relative);
      if (table) return table;
    }
  }
}

function templateText(template, sourceFile, expressions) {
  if (ts.isNoSubstitutionTemplateLiteral(template))
    return template.text.replaceAll(/\s+/gu, ' ').trim();
  let value = template.head.text;
  for (const span of template.templateSpans) {
    if (expressions) value += `\${${span.expression.getText(sourceFile)}}`;
    value += span.literal.text;
  }
  return value.replaceAll(/\s+/gu, ' ').trim();
}

function unwrapExpression(node) {
  let current = node;
  while (
    current &&
    (ts.isAsExpression(current) ||
      ts.isSatisfiesExpression(current) ||
      ts.isParenthesizedExpression(current) ||
      ts.isNonNullExpression(current))
  ) {
    current = current.expression;
  }
  return current;
}

function isDatabaseReceiver(node, aliases = DATABASE_NAMES) {
  const current = unwrapExpression(node);
  if (ts.isIdentifier(current)) return aliases.has(current.text);
  if (ts.isPropertyAccessExpression(current) || ts.isElementAccessExpression(current)) {
    return isDatabaseReceiver(current.expression, aliases);
  }
  if (ts.isCallExpression(current)) return isDatabaseReceiver(current.expression, aliases);
  return false;
}

function bindingName(element) {
  const property = element.propertyName ?? element.name;
  const current = ts.isComputedPropertyName(property)
    ? unwrapExpression(property.expression)
    : property;
  return ts.isIdentifier(current) || ts.isStringLiteralLike(current) ? current.text : undefined;
}

function staticMemberName(node) {
  const current = unwrapExpression(node);
  if (ts.isPropertyAccessExpression(current)) return current.name.text;
  if (ts.isElementAccessExpression(current)) {
    const member = unwrapExpression(current.argumentExpression);
    if (ts.isStringLiteralLike(member)) return member.text;
  }
}

function possibleQueryReference(node, aliases) {
  const current = unwrapExpression(node);
  if (ts.isIdentifier(current)) return aliases.has(current.text);
  if (ts.isPropertyAccessExpression(current)) return current.name.text === 'query';
  if (ts.isElementAccessExpression(current)) {
    const member = unwrapExpression(current.argumentExpression);
    return !ts.isStringLiteralLike(member) || member.text === 'query';
  }
  return false;
}

function bindingIdentifiers(name) {
  if (ts.isIdentifier(name)) return [name.text];
  if (ts.isObjectBindingPattern(name) || ts.isArrayBindingPattern(name)) {
    return name.elements.flatMap((element) =>
      ts.isBindingElement(element) ? bindingIdentifiers(element.name) : [],
    );
  }
  return [];
}

function isExportedVariable(declaration) {
  const statement = declaration.parent?.parent;
  return (
    statement &&
    ts.isVariableStatement(statement) &&
    statement.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword)
  );
}

function analyze(relative, source, registry, found, finiteIteratorSource) {
  const sourceFile = ts.createSourceFile(
    relative,
    source,
    ts.ScriptTarget.Latest,
    true,
    relative.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  const family = sourceFamily(source);
  let sqlImported = false;
  const timerNamespaces = new Set();
  const schedulerAliases = new Map([...SCHEDULERS, ['setTimeout', 'setTimeout']]);
  const databaseAliases = new Set(DATABASE_NAMES);
  const functionAliases = new Map();
  const queryAliases = new Set();
  const consumerOwners = new Map();
  const exportedNames = new Set();

  function reviewedQueryOwner(node) {
    const declaration = ownerDeclaration(node, sourceFile, false);
    if (!declaration) return false;
    const owner = `${relative}#${declaration.name.getText(sourceFile)}`;
    if (!REVIEWED_QUERY_OWNERS.has(owner)) return false;
    const digest = createHash('sha256').update(declaration.getText(sourceFile)).digest('hex');
    const exact = `${owner}|${digest}`;
    if (!registry.queryOwners.has(exact)) fail(`reviewed query owner changed in ${relative}`);
    const previous = found.queryOwnerDeclarations.get(owner);
    if (previous && previous !== declaration) fail(`duplicate query owner in ${relative}`);
    found.queryOwnerDeclarations.set(owner, declaration);
    found.queryOwners.add(exact);
    return true;
  }

  // The read lease forwards compiled Kysely statements through one deadline guard.
  // Permit only that exact wire call and bind its complete lease/cleanup body.
  function guardedReadConnectionQuery(call) {
    const declaration = ownerDeclaration(call, sourceFile, false);
    if (
      relative !== 'read-connection.ts' ||
      declaration?.name.getText(sourceFile) !== 'createReadConnection' ||
      call.getText(sourceFile).replaceAll(/\s+/gu, '') !== 'reserved.query(text,[...parameters])'
    )
      return false;
    const digest = createHash('sha256').update(declaration.getText(sourceFile)).digest('hex');
    const control = `${relative}#createReadConnection|guarded-driver-sha256:${digest}`;
    if (!registry.rawControls.has(control)) fail('guarded read connection changed');
    found.raw.add(control);
    return true;
  }

  // Runtime adapter forwards compiled statements only; pin its entire cache and
  // lease body so adding arbitrary raw SQL cannot inherit this exception.
  function guardedRuntimeQuery(call) {
    let declaration = call.parent;
    while (declaration && !ts.isFunctionDeclaration(declaration)) declaration = declaration.parent;
    if (
      relative !== 'runtime-query-pool.ts' ||
      declaration?.name.getText(sourceFile) !== 'runtimeQueryPool' ||
      ![
        'client.query(text)',
        'client.query({...(name?{name}:{}),text,values:[...parameters]})',
      ].includes(call.getText(sourceFile).replaceAll(/\s+/gu, ''))
    )
      return false;
    const digest = createHash('sha256').update(declaration.getText(sourceFile)).digest('hex');
    const control = `${relative}#runtimeQueryPool|guarded-driver-sha256:${digest}`;
    if (!registry.rawControls.has(control)) fail('guarded runtime query pool changed');
    found.raw.add(control);
    return true;
  }

  function reviewedCte(table, call) {
    const allowed = new Map([
      [
        'ledger/workspace.ts#readSummary',
        [
          'current_postings',
          'matching_revisions',
          'summary_postings',
          'summary_revisions',
          'summary_accounts',
        ],
      ],
      [
        'ledger/projection-contributions.ts#canonicalReportPostings',
        ['report_postings', 'report_revisions', 'report_category_postings', 'report_allocations'],
      ],
      [
        'ledger/reports.ts#readAnalysisFlows',
        ['analysis_flows', 'analysis_category_ids', 'analysis_category_names'],
      ],
      ['ledger/reports.ts#readAnalysisTagExpenses', ['analysis_tag_flows']],
      ['ledger/reports.ts#readReportAmountKeys', ['report_amount_flows', 'report_amount_rates']],
      ['ledger/projection-contributions.ts#readProjectionContributions', ['projection_revisions']],
      ['ledger/reports.ts#aggregateReportCells', ['aggregate_report_cells']],
      ['ledger/debt-positions.ts#readDebtPositions', ['debt_revisions']],
      ['ledger/journal-page.ts#readJournalPageRelations', ['page_postings', 'page_accounts']],
      [
        'ledger/import-batch.ts#bankHistoryMatches',
        ['match_revisions', 'match_requests', 'match_candidates', 'ranked_candidates'],
      ],
    ]);
    if (!allowed.get(relative + '#' + owner(call, sourceFile))?.includes(table)) return false;
    function definedBefore(receiver) {
      let current = receiver;
      while (ts.isCallExpression(current) && ts.isPropertyAccessExpression(current.expression)) {
        if (current.expression.name.text === 'with') {
          let name = current.arguments[0];
          if (ts.isArrowFunction(name)) {
            name = name.body;
            while (ts.isCallExpression(name) && ts.isPropertyAccessExpression(name.expression))
              name = name.expression.expression;
            name = ts.isCallExpression(name) ? name.arguments[0] : undefined;
          }
          if (name && ts.isStringLiteralLike(name) && name.text === table) return true;
        }
        current = current.expression.expression;
      }
      return false;
    }
    if (definedBefore(call.expression.expression)) return reviewedQueryOwner(call);
    // A defining .with callback can use CTEs defined earlier on its own receiver.
    // Do not accept names from sibling queries, later definitions or outer owners.
    let root = call;
    while (ts.isCallExpression(root) && ts.isPropertyAccessExpression(root.expression))
      root = root.expression.expression;
    for (let parent = call.parent; parent && parent !== sourceFile; parent = parent.parent) {
      if (ts.isFunctionDeclaration(parent)) break;
      if (!ts.isArrowFunction(parent)) continue;
      const enclosing = parent.parent;
      if (!ts.isIdentifier(root)) return false;
      // A predicate may close over its defining .with callback's db. Skip
      // unrelated callbacks, but never cross a receiver shadowing boundary.
      if (!parent.parameters.some((parameter) => parameter.name.getText(sourceFile) === root.text))
        continue;
      if (
        !ts.isCallExpression(enclosing) ||
        !ts.isPropertyAccessExpression(enclosing.expression) ||
        enclosing.expression.name.text !== 'with' ||
        enclosing.arguments[1] !== parent ||
        parent.parameters[0]?.name.getText(sourceFile) !== root.text
      )
        return false;
      return definedBefore(enclosing.expression.expression) && reviewedQueryOwner(call);
    }
    return false;
  }

  function resemblesRawQuery(argument) {
    const current = unwrapExpression(argument);
    if (!current || !ts.isStringLiteralLike(current)) return true;
    const words = current.text.toLowerCase().match(/[a-z_][a-z0-9_]*/gu) ?? [];
    return (
      words.length !== 1 ||
      current.text.trim().toLowerCase() !== words[0] ||
      SQL_COMMANDS.has(words[0]) ||
      registry.tables.has(words[0])
    );
  }

  function schedulerFrom(node) {
    const current = unwrapExpression(node);
    if (ts.isIdentifier(current)) return schedulerAliases.get(current.text);
    if (ts.isPropertyAccessExpression(current)) {
      const receiver = unwrapExpression(current.expression);
      if (
        current.name.text === 'nextTick' &&
        ts.isIdentifier(receiver) &&
        receiver.text === 'process'
      ) {
        return 'nextTick';
      }
      if (ts.isIdentifier(receiver) && timerNamespaces.has(receiver.text)) {
        return current.name.text === 'setTimeout'
          ? 'setTimeout'
          : SCHEDULERS.get(current.name.text);
      }
      if (ts.isIdentifier(receiver) && receiver.text === 'globalThis') {
        return current.name.text === 'setTimeout'
          ? 'setTimeout'
          : SCHEDULERS.get(current.name.text);
      }
    }
    if (
      ts.isCallExpression(current) &&
      ts.isPropertyAccessExpression(current.expression) &&
      current.expression.name.text === 'bind'
    ) {
      return schedulerFrom(current.expression.expression);
    }
  }

  function resolvesTo(name, target) {
    const seen = new Set();
    let current = name;
    while (!seen.has(current)) {
      if (current === target) return true;
      seen.add(current);
      current = functionAliases.get(current);
      if (!current) return false;
    }
    return false;
  }

  function callbackRecurses(argument, currentOwner) {
    const callback = unwrapExpression(argument);
    if (ts.isIdentifier(callback)) return resolvesTo(callback.text, currentOwner);
    let recursive = false;
    function inspect(node) {
      if (
        ts.isCallExpression(node) &&
        ts.isIdentifier(node.expression) &&
        resolvesTo(node.expression.text, currentOwner)
      ) {
        recursive = true;
        return;
      }
      ts.forEachChild(node, inspect);
    }
    inspect(callback);
    return recursive;
  }

  function addConsumer(call, operation) {
    if (!family) fail(`consumer file requires one tenancy family in ${relative}`);
    if (REVIEWED_QUERY_OWNERS.has(relative + '#' + owner(call, sourceFile)))
      reviewedQueryOwner(call);
    for (const table of relations(call.arguments[0], relative)) {
      if (reviewedCte(table, call)) continue;
      const entry = registry.tables.get(table);
      if (!entry) fail(`unregistered table ${table} in ${relative}`);
      const key = `${table}|${relative}#${owner(call, sourceFile)}|${operation}|${family}`;
      const declaration = ownerDeclaration(call, sourceFile);
      if (consumerOwners.has(key) && consumerOwners.get(key) !== declaration)
        fail(`ambiguous consumer identity: ${key}`);
      consumerOwners.set(key, declaration);
      found.consumers.add(key);
    }
  }

  function schedule(node, mechanism) {
    const timer = `${relative}#${owner(node, sourceFile)}|${node.getText(sourceFile).replaceAll(/\s+/gu, '')}`;
    if (mechanism === 'setTimeout' && registry.boundedTimers.has(timer)) {
      if (found.boundedTimers.has(timer)) fail(`duplicate bounded timer in ${relative}`);
      found.boundedTimers.add(timer);
      return;
    }
    const key = `${relative}#${owner(node, sourceFile)}|${mechanism}`;
    if (FINITE_SITE_OWNERS.has(key)) {
      if (found.finiteSiteOwners.has(key)) fail(`duplicate finite site in ${relative}`);
      found.finiteSiteOwners.add(key);
      let boundary = node;
      if (
        key === 'apps/web/src/plugins/enable-banking/history.tsx#BankHistory|setInterval' ||
        key === 'apps/web/src/plugins/server-integrations/view.tsx#ServerIntegrations|setInterval'
      ) {
        while (
          boundary &&
          !(
            ts.isCallExpression(boundary) &&
            ts.isIdentifier(boundary.expression) &&
            boundary.expression.text === 'useEffect'
          )
        )
          boundary = boundary.parent;
        if (!boundary) fail(`finite site has no effect boundary in ${relative}`);
      }
      // Request reader limits depend on deadlines outside the loop. Pin the file
      // containing both the reader and its caller's timeout/abort setup.
      const hash = createHash('sha256');
      if (mechanism === 'async-iterator') {
        // These actor walks execute within already registered interval workers.
        // Pin both the worker/import/stop guards and the shared paged generator.
        hash.update(sourceFile.text.replaceAll(/\s+/gu, ''));
        hash.update('\0');
        hash.update(finiteIteratorSource.replaceAll(/\s+/gu, ''));
      } else if (key === 'apps/agent/src/valtally/scripts/import-runner.ts#main|unbounded-loop') {
        // The polling deadline is declared before the loop. Pin the complete
        // one-shot helper, including relay/start deadlines and CLI entry guard.
        hash.update(sourceFile.text.replaceAll(/\s+/gu, ''));
      } else hash.update(boundary.getText(sourceFile).replaceAll(/\s+/gu, ''));
      const digest = hash.digest('hex');
      const exact = `${key}|${digest}`;
      if (registry.finiteSites.has(exact)) {
        if (found.finiteSites.has(exact)) fail(`duplicate finite site in ${relative}`);
        found.finiteSites.add(exact);
        return;
      }
    }
    found.schedulers.add(`${relative}#${owner(node, sourceFile)}|${mechanism}`);
  }

  function recordAlias(name, initializer) {
    const unwrapped = unwrapExpression(initializer);
    if (ts.isIdentifier(unwrapped)) {
      functionAliases.set(name, unwrapped.text);
      if (resolvesTo(name, 'maintainSetupAuthority')) {
        fail(`aliased or indirect setup initializer in ${relative}`);
      }
    }
    if (possibleQueryReference(unwrapped, queryAliases)) queryAliases.add(name);
    if (isDatabaseReceiver(unwrapped, databaseAliases)) databaseAliases.add(name);
    if (
      ts.isIdentifier(unwrapped) &&
      (unwrapped.text === 'globalThis' || timerNamespaces.has(unwrapped.text))
    ) {
      timerNamespaces.add(name);
    }
    const mechanism = schedulerFrom(initializer);
    if (mechanism) schedulerAliases.set(name, mechanism);
  }

  function objectLiteralPropertyName(property) {
    if (!('name' in property) || !property.name) return;
    const name = ts.isComputedPropertyName(property.name)
      ? unwrapExpression(property.name.expression)
      : property.name;
    if (ts.isIdentifier(name) || ts.isStringLiteralLike(name)) return name.text;
  }

  function objectLiteralValue(object, name) {
    let value;
    for (const property of object.properties) {
      if (ts.isSpreadAssignment(property)) {
        const spread = unwrapExpression(property.expression);
        if (ts.isObjectLiteralExpression(spread)) {
          const spreadValue = objectLiteralValue(spread, name);
          if (spreadValue) value = spreadValue;
        }
        continue;
      }
      if (objectLiteralPropertyName(property) !== name) continue;
      value = ts.isPropertyAssignment(property)
        ? property.initializer
        : ts.isShorthandPropertyAssignment(property)
          ? property.name
          : property;
    }
    return value;
  }

  function objectLiteralPropertyNames(object, names = new Set()) {
    for (const property of object.properties) {
      if (ts.isSpreadAssignment(property)) {
        const spread = unwrapExpression(property.expression);
        if (ts.isObjectLiteralExpression(spread)) objectLiteralPropertyNames(spread, names);
        continue;
      }
      const name = objectLiteralPropertyName(property);
      if (name) names.add(name);
    }
    return names;
  }

  function guardSetupObjectLiteral(object) {
    for (const name of objectLiteralPropertyNames(object)) {
      const propertyValue = objectLiteralValue(object, name);
      const current = propertyValue && unwrapExpression(propertyValue);
      if (
        current &&
        ts.isIdentifier(current) &&
        resolvesTo(current.text, 'maintainSetupAuthority')
      ) {
        fail(`aliased or indirect setup initializer in ${relative}`);
      }
    }
  }

  function staticArrayElements(array) {
    return array.elements.flatMap((element) => {
      if (!ts.isSpreadElement(element)) return [element];
      const spread = unwrapExpression(element.expression);
      return ts.isArrayLiteralExpression(spread) ? staticArrayElements(spread) : [element];
    });
  }

  function recordBinding(name, initializer) {
    const value = initializer ? unwrapExpression(initializer) : undefined;
    if (ts.isIdentifier(name)) {
      if (value) recordAlias(name.text, value);
      return;
    }
    if (!ts.isObjectBindingPattern(name) && !ts.isArrayBindingPattern(name)) return;

    for (const [index, element] of name.elements.entries()) {
      if (!ts.isBindingElement(element)) continue;
      if (element.dotDotDotToken) {
        if (value && ts.isArrayBindingPattern(name) && ts.isArrayLiteralExpression(value)) {
          recordBinding(
            element.name,
            ts.factory.createArrayLiteralExpression(staticArrayElements(value).slice(index)),
          );
          continue;
        }
        if (!value || !ts.isObjectBindingPattern(name) || !ts.isIdentifier(element.name)) {
          continue;
        }
        if (isDatabaseReceiver(value, databaseAliases)) databaseAliases.add(element.name.text);
        if (
          ts.isIdentifier(value) &&
          (value.text === 'globalThis' || timerNamespaces.has(value.text))
        ) {
          timerNamespaces.add(element.name.text);
        }
        if (ts.isObjectLiteralExpression(value)) guardSetupObjectLiteral(value);
        continue;
      }
      recordBinding(element.name, element.initializer);
    }

    if (ts.isArrayBindingPattern(name)) {
      if (!value || !ts.isArrayLiteralExpression(value)) return;
      const values = staticArrayElements(value);
      for (const [index, element] of name.elements.entries()) {
        const elementValue = values[index];
        if (
          ts.isBindingElement(element) &&
          !element.dotDotDotToken &&
          elementValue &&
          !ts.isOmittedExpression(elementValue)
        ) {
          recordBinding(element.name, elementValue);
        }
      }
      return;
    }

    const database = value ? isDatabaseReceiver(value, databaseAliases) : false;
    const timers =
      value &&
      ts.isIdentifier(value) &&
      (value.text === 'globalThis' || timerNamespaces.has(value.text));
    for (const element of name.elements) {
      if (!ts.isBindingElement(element) || element.dotDotDotToken) continue;
      const method = bindingName(element);
      if (!method) continue;
      if (ts.isIdentifier(element.name)) {
        if (
          (database && DATABASE_METHODS.has(method)) ||
          (!database && (OPERATIONS.has(method) || JOINS.has(method) || method === 'executeQuery'))
        ) {
          fail(`detached or bound database method in ${relative}`);
        }
        if (database && method === 'query') {
          fail(`detached or bound raw query in ${relative}`);
        }
        if (!database && method === 'query') queryAliases.add(element.name.text);
        if (timers) {
          const mechanism = method === 'setTimeout' ? 'setTimeout' : SCHEDULERS.get(method);
          if (mechanism) schedulerAliases.set(element.name.text, mechanism);
        }
      }
      if (value && ts.isObjectLiteralExpression(value)) {
        const propertyValue = objectLiteralValue(value, method);
        if (propertyValue) recordBinding(element.name, propertyValue);
      }
    }
  }

  function visit(node) {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      const module = node.moduleSpecifier.text;
      const bindings = node.importClause?.namedBindings;
      if (
        bindings &&
        ts.isNamespaceImport(bindings) &&
        (module === 'kysely' || module.endsWith('/setup-authority.js'))
      ) {
        fail(`namespace guarded import in ${relative}`);
      }
      if (bindings && ts.isNamespaceImport(bindings) && TIMER_MODULES.has(module)) {
        timerNamespaces.add(bindings.name.text);
      }
      if (bindings && ts.isNamedImports(bindings)) {
        for (const entry of bindings.elements) {
          const imported = entry.propertyName?.text ?? entry.name.text;
          if (module === 'kysely' && imported === 'sql') {
            if (entry.name.text !== 'sql') fail(`aliased sql in ${relative}`);
            sqlImported = true;
          }
          if (
            module.endsWith('/setup-authority.js') &&
            imported === 'maintainSetupAuthority' &&
            entry.name.text !== imported
          ) {
            fail(`aliased or indirect setup initializer in ${relative}`);
          }
          if (TIMER_MODULES.has(module)) {
            const mechanism = imported === 'setTimeout' ? 'setTimeout' : SCHEDULERS.get(imported);
            if (mechanism) schedulerAliases.set(entry.name.text, mechanism);
          }
        }
      }
    }
    if (ts.isExportDeclaration(node)) {
      const module =
        node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)
          ? node.moduleSpecifier.text
          : undefined;
      const exports = node.exportClause;
      if (module?.endsWith('/setup-authority.js') && !node.isTypeOnly) {
        if (
          !exports ||
          !ts.isNamedExports(exports) ||
          exports.elements.some(
            (entry) =>
              !entry.isTypeOnly &&
              (entry.propertyName?.text ?? entry.name.text) === 'maintainSetupAuthority',
          )
        ) {
          fail(`re-exported setup initializer in ${relative}`);
        }
      }
      if (module && TIMER_MODULES.has(module) && !node.isTypeOnly) {
        if (
          !exports ||
          !ts.isNamedExports(exports) ||
          exports.elements.some((entry) => {
            const name = entry.propertyName?.text ?? entry.name.text;
            return !entry.isTypeOnly && (name === 'setTimeout' || SCHEDULERS.has(name));
          })
        ) {
          fail(`exported scheduler alias in ${relative}`);
        }
      }
      if (!module && exports && ts.isNamedExports(exports)) {
        for (const entry of exports.elements) {
          if (!entry.isTypeOnly) exportedNames.add(entry.propertyName?.text ?? entry.name.text);
        }
      }
    }
    if (ts.isExportAssignment(node)) {
      const expression = unwrapExpression(node.expression);
      if (ts.isIdentifier(expression)) exportedNames.add(expression.text);
      if (schedulerFrom(expression)) fail(`exported scheduler alias in ${relative}`);
    }
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
      if (ts.isIdentifier(node.left)) {
        recordAlias(node.left.text, node.right);
      } else {
        const value = unwrapExpression(node.right);
        if (ts.isIdentifier(value) && resolvesTo(value.text, 'maintainSetupAuthority')) {
          fail(`aliased or indirect setup initializer in ${relative}`);
        }
      }
    }
    if (ts.isParameter(node)) {
      recordBinding(node.name, node.initializer);
    }
    if (ts.isVariableDeclaration(node)) {
      const initializer = node.initializer;
      if (/^sql(?:$|\.)/u.test(initializer?.getText(sourceFile) ?? '')) {
        fail(`aliased sql or raw builder in ${relative}`);
      }
      recordBinding(node.name, initializer);
      if (isExportedVariable(node)) {
        for (const name of bindingIdentifiers(node.name)) exportedNames.add(name);
      }
    }
    if (ts.isPropertyAccessExpression(node)) {
      const invocationTarget = unwrapExpression(node.expression);
      const dynamicDatabaseTarget =
        ts.isElementAccessExpression(invocationTarget) &&
        isDatabaseReceiver(invocationTarget.expression, databaseAliases) &&
        staticMemberName(invocationTarget) === undefined;
      if (
        ['apply', 'bind', 'call'].includes(staticMemberName(node)) &&
        possibleQueryReference(node.expression, queryAliases) &&
        !dynamicDatabaseTarget
      ) {
        fail(`detached or bound raw query in ${relative}`);
      }
      const rawQuery =
        node.name.text === 'query' && isDatabaseReceiver(node.expression, databaseAliases);
      // Fastify's raw response is a stream, not a detached SQL raw builder. Only
      // the direct response-finish listener shape is exempt; aliases and raw
      // database receivers still follow the strict method checks below.
      const responseFinishListener =
        node.name.text === 'raw' &&
        ts.isIdentifier(node.expression) &&
        node.expression.text === 'reply' &&
        !isDatabaseReceiver(node.expression, databaseAliases) &&
        ts.isPropertyAccessExpression(node.parent) &&
        node.parent.name.text === 'once' &&
        ts.isCallExpression(node.parent.parent) &&
        node.parent.parent.expression === node.parent &&
        node.parent.parent.arguments.length === 2 &&
        ts.isStringLiteral(node.parent.parent.arguments[0]) &&
        node.parent.parent.arguments[0].text === 'finish';
      if (
        !responseFinishListener &&
        ((DATABASE_METHODS.has(node.name.text) &&
          (!['from', 'using'].includes(node.name.text) ||
            isDatabaseReceiver(node.expression, databaseAliases))) ||
          rawQuery)
      ) {
        if (!(ts.isCallExpression(node.parent) && node.parent.expression === node)) {
          fail(
            `${rawQuery ? 'detached or bound raw query' : 'detached or bound database method'} in ${relative}`,
          );
        }
      }
    }
    if (ts.isElementAccessExpression(node)) {
      const method = node.argumentExpression;
      const database = isDatabaseReceiver(node.expression, databaseAliases);
      const methodName = ts.isStringLiteralLike(method) ? method.text : undefined;
      if (
        ['apply', 'bind', 'call'].includes(staticMemberName(node)) &&
        possibleQueryReference(node.expression, queryAliases)
      ) {
        fail(`detached or bound raw query in ${relative}`);
      }
      if (
        !database &&
        ts.isCallExpression(node.parent) &&
        node.parent.expression === node &&
        resemblesRawQuery(node.parent.arguments[0])
      ) {
        fail(`raw query bypass in ${relative}`);
      }
      if (
        (methodName !== undefined && DATABASE_METHODS.has(methodName)) ||
        (database && (methodName === undefined || methodName === 'query')) ||
        (ts.isIdentifier(node.expression) && node.expression.text === 'sql')
      ) {
        fail(`computed database method in ${relative}`);
      }
    }
    if (ts.isCallExpression(node)) {
      const callee = unwrapExpression(node.expression);
      if (callee !== node.expression) {
        if (
          ts.isPropertyAccessExpression(callee) &&
          callee.name.text === 'query' &&
          resemblesRawQuery(node.arguments[0])
        ) {
          fail(`raw query bypass in ${relative}`);
        }
        if (
          ts.isIdentifier(callee) &&
          queryAliases.has(callee.text) &&
          resemblesRawQuery(node.arguments[0])
        ) {
          fail(`detached or bound raw query in ${relative}`);
        }
        if (ts.isElementAccessExpression(callee)) {
          const method = unwrapExpression(callee.argumentExpression);
          const database = isDatabaseReceiver(callee.expression, databaseAliases);
          const methodName = ts.isStringLiteralLike(method) ? method.text : undefined;
          if (
            (methodName !== undefined && DATABASE_METHODS.has(methodName)) ||
            (database && (methodName === undefined || methodName === 'query')) ||
            (ts.isIdentifier(callee.expression) && callee.expression.text === 'sql')
          ) {
            fail(`computed database method in ${relative}`);
          }
          if (!database && resemblesRawQuery(node.arguments[0])) {
            fail(`raw query bypass in ${relative}`);
          }
        }
      }
      if (ts.isPropertyAccessExpression(callee)) {
        const method = callee.name.text;
        const receiver = callee.expression.getText(sourceFile);
        const receiverExpression = unwrapExpression(callee.expression);
        if (
          ['apply', 'bind', 'call'].includes(method) &&
          ts.isIdentifier(receiverExpression) &&
          queryAliases.has(receiverExpression.text)
        ) {
          fail(`detached or bound raw query in ${relative}`);
        }
        if (
          ['apply', 'bind', 'call'].includes(method) &&
          ts.isIdentifier(receiverExpression) &&
          resolvesTo(receiverExpression.text, 'maintainSetupAuthority')
        ) {
          fail(`aliased or indirect setup initializer in ${relative}`);
        }
        if (
          method === 'executeQuery' ||
          (method === 'query' &&
            (isDatabaseReceiver(node.expression.expression, databaseAliases) ||
              resemblesRawQuery(node.arguments[0]))) ||
          (method === 'raw' && receiver !== 'sql')
        ) {
          if (!guardedReadConnectionQuery(node) && !guardedRuntimeQuery(node))
            fail(`raw query bypass in ${relative}`);
        }
        if (OPERATIONS.has(method)) addConsumer(node, OPERATIONS.get(method));
        else if (JOINS.has(method) || method === 'from' || method === 'using') {
          const knownStatic =
            method === 'from' && ['Array', 'Buffer', 'Uint8Array'].includes(receiver);
          if (!knownStatic) {
            if (!rootTable(node, relative)) fail(`detached Kysely ${method} in ${relative}`);
            addConsumer(node, 'read');
          }
        }
        if (method === 'raw' && receiver === 'sql') {
          const raw = `${relative}#${owner(node, sourceFile)}|sql.raw(${node.arguments[0]?.getText(sourceFile)})`;
          if (!registry.rawControls.has(raw)) fail(`unreviewed sql.raw in ${relative}`);
          found.raw.add(raw);
        }
        const scheduler =
          ['apply', 'call'].includes(method) && schedulerFrom(callee.expression)
            ? schedulerFrom(callee.expression)
            : schedulerFrom(callee);
        if (scheduler) schedule(node, scheduler);
        if (method === 'subscribe') schedule(node, 'subscription');
        if (
          ['then', 'catch', 'finally'].includes(method) &&
          node.arguments.some((argument) =>
            callbackRecurses(
              argument,
              ownerDeclaration(node, sourceFile, false, true)?.name.getText(sourceFile),
            ),
          )
        )
          schedule(node, 'promise-recursion');
      } else if (ts.isIdentifier(callee)) {
        const name = callee.text;
        if (queryAliases.has(name) && resemblesRawQuery(node.arguments[0])) {
          fail(`detached or bound raw query in ${relative}`);
        }
        if (name === 'setTimeout') {
          const approved =
            `${relative}#${owner(node, sourceFile)}` === registry.process.retry[0].value;
          const exact =
            node.getText(sourceFile).replaceAll(/\s+/gu, '') ===
            'setTimeout(()=>voidattempt(),retryMilliseconds)';
          if (approved && exact) found.retryCount += 1;
          else schedule(node, 'setTimeout');
        } else {
          const mechanism = schedulerAliases.get(name);
          if (mechanism) schedule(node, mechanism);
        }
        if (name === 'maintainSetupAuthority') {
          found.starters.push(`${relative}#${owner(node, sourceFile)}`);
        }
      }
      if (ts.isCallExpression(callee)) {
        const boundScheduler = schedulerFrom(callee);
        if (boundScheduler) schedule(node, boundScheduler);
      }
    }
    if (ts.isTaggedTemplateExpression(node)) {
      if (!sqlImported || !ts.isIdentifier(node.tag) || node.tag.text !== 'sql') {
        fail(`aliased or unbound SQL template in ${relative}`);
      }
      const raw = `${relative}#${owner(node, sourceFile)}|${templateText(node.template, sourceFile, true)}`;
      const executed =
        ts.isPropertyAccessExpression(node.parent) && node.parent.name.text === 'execute';
      if (executed) {
        if (!registry.rawControls.has(raw)) fail(`unreviewed executed SQL in ${relative}`);
        found.raw.add(raw);
      } else if (
        TABLE_SQL.test(templateText(node.template, sourceFile, false)) ||
        !containingTable(node, relative)
      ) {
        // Bounded subqueries and query-builder helper projections require an exact
        // reviewed control, including their tenant predicates and recursion limits.
        if (!registry.rawControls.has(raw))
          fail(`table-bearing or detached SQL fragment in ${relative}`);
        found.raw.add(raw);
      }
    }
    if (ts.isForOfStatement(node) && node.awaitModifier) schedule(node, 'async-iterator');
    if (
      ((ts.isWhileStatement(node) || ts.isDoStatement(node)) &&
        node.expression.kind === ts.SyntaxKind.TrueKeyword) ||
      (ts.isForStatement(node) &&
        (!node.condition || node.condition.kind === ts.SyntaxKind.TrueKeyword))
    ) {
      schedule(node, 'unbounded-loop');
    }
    if (
      relative === 'main.ts' &&
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.name.text === 'COMMANDS'
    ) {
      let initializer = node.initializer;
      while (
        initializer &&
        (ts.isAsExpression(initializer) ||
          ts.isSatisfiesExpression(initializer) ||
          ts.isParenthesizedExpression(initializer))
      ) {
        initializer = initializer.expression;
      }
      if (!initializer || !ts.isArrayLiteralExpression(initializer))
        fail('main COMMANDS must be literal');
      found.commands = initializer.elements.map((entry) => {
        if (!ts.isStringLiteralLike(entry)) fail('main COMMANDS contains a dynamic entry');
        return entry.text;
      });
    }
    ts.forEachChild(node, visit);
  }
  visit(sourceFile);
  for (const name of exportedNames) {
    if (schedulerAliases.has(name) || timerNamespaces.has(name)) {
      fail(`exported scheduler alias in ${relative}`);
    }
    if (resolvesTo(name, 'maintainSetupAuthority')) {
      fail(`re-exported setup initializer in ${relative}`);
    }
  }
}

async function inventory(registry, layout) {
  const finiteIteratorSource = await readFile(
    'apps/server/src/access/background-actors.ts',
    'utf8',
  );
  const result = {
    consumers: new Set(),
    raw: new Set(),
    queryOwners: new Set(),
    queryOwnerDeclarations: new Map(),
    schedulers: new Set(),
    boundedTimers: new Set(),
    finiteSites: new Set(),
    finiteSiteOwners: new Set(),
    starters: [],
    retryCount: 0,
    commands: undefined,
  };
  for (const root of layout.sourceRoots) {
    for (const { file, relative } of await sourceFiles(root)) {
      analyze(relative, await readFile(file, 'utf8'), registry, result, finiteIteratorSource);
    }
  }
  return result;
}

async function checkProcesses(registry, found, manifests) {
  if (!found.commands) fail('main COMMANDS is missing');
  equalSets(found.commands, registry.process.commands.keys(), 'main commands');
  equalSets(registry.process.packages.keys(), manifests, 'package manifests');
  for (const [manifest, expected] of registry.process.packages) {
    equalSets(Object.keys((await json(manifest)).scripts ?? {}), expected, `${manifest} scripts`);
  }
  const directives = { ENTRYPOINT: [], CMD: [] };
  for (const line of (await readFile('docker/Dockerfile', 'utf8')).split('\n')) {
    const match = /^(ENTRYPOINT|CMD)\s+(.*)$/u.exec(line.trim());
    if (match) directives[match[1]].push(JSON.parse(match[2]));
  }
  const split = registry.process.docker.indexOf('--');
  if (
    directives.ENTRYPOINT.length !== 1 ||
    directives.CMD.length !== 1 ||
    JSON.stringify(directives.ENTRYPOINT[0]) !==
      JSON.stringify(registry.process.docker.slice(0, split)) ||
    JSON.stringify(directives.CMD[0]) !== JSON.stringify(registry.process.docker.slice(split + 1))
  ) {
    fail('Docker process inventory differs');
  }
  const compose = JSON.parse(process.env.VALTALLY_COMPOSE_MODEL);
  const services = Object.entries(compose.services ?? {}).map(([name, service]) => [
    name,
    Array.isArray(service.command) ? service.command.join(' ') : '',
  ]);
  equalSets(
    services.map((entry) => entry.join('|')),
    registry.process.compose.map(({ name, command }) => `${name}|${command}`),
    'Compose processes',
  );
  if (
    found.retryCount !== 1 ||
    found.starters.length !== 1 ||
    found.starters[0] !== registry.process.retry[1].value
  ) {
    fail('setup retry is not anchored to one initialization site');
  }
}

async function main() {
  const registry = await loadRegistry();
  await checkRecord(registry);
  const layout = await workspaceLayout();
  const found = await inventory(registry, layout);
  equalSets(
    found.consumers,
    registry.consumers.map(({ key }) => key),
    'database consumers',
  );
  equalSets(found.raw, registry.rawControls, 'raw controls');
  equalSets(found.queryOwners, registry.queryOwners, 'query owners');
  equalSets(found.boundedTimers, registry.boundedTimers, 'bounded timers');
  equalSets(found.finiteSites, registry.finiteSites, 'finite sites');
  equalSets(
    found.schedulers,
    registry.workers.entries
      .filter(({ mechanism }) => mechanism !== 'command')
      .map(({ path, symbol, mechanism }) => `${path}#${symbol}|${mechanism}`),
    'worker schedulers',
  );
  await checkProcesses(registry, found, layout.manifests);
}

main().catch((error) => {
  process.stderr.write(`verify: ${error instanceof Error ? error.message : 'unknown failure'}\n`);
  process.exitCode = 1;
});
