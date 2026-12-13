import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import path from 'node:path';
import { fileURLToPath, pathToFileURL, URL } from 'node:url';
import { TextDecoder } from 'node:util';
import { format as formatText } from 'prettier';
import ts from 'typescript';

const repoRoot = path.resolve(fileURLToPath(new URL('../', import.meta.url)));
const expectedEvalFamilies = ['database-migration', 'api-backed-flow', 'localized-ui-flow'];
const expectedEvalCaseContracts = [
  {
    id: 'm0-database-migration',
    family: 'database-migration',
    graders: [
      'format',
      'lint',
      'typecheck',
      'unit',
      'architecture',
      'integration',
      'compose',
      'reproducible',
      'clean-tree',
    ],
  },
  {
    id: 'm0-api-backed-flow',
    family: 'api-backed-flow',
    graders: [
      'format',
      'lint',
      'typecheck',
      'unit',
      'contract',
      'integration',
      'browser',
      'compose',
      'supply-chain',
      'reproducible',
      'clean-tree',
    ],
  },
  {
    id: 'm0-localized-ui-flow',
    family: 'localized-ui-flow',
    graders: [
      'format',
      'lint',
      'typecheck',
      'unit',
      'contract',
      'i18n',
      'browser',
      'metrics',
      'reproducible',
      'clean-tree',
    ],
  },
];
const emptySecretExceptionPolicy = { schema_version: 1, exceptions: [] };
const agentEvalHarnessInventoryPath = 'evals/agent/harness-paths.json';
const agentEvalPolicyAnchorPath = 'evals/agent/policy-anchor.json';
const agentEvalPolicyEpoch3Path = 'evals/agent/policy-epoch-3.json';
const agentEvalPolicyEpoch3TrialsPath = 'evals/agent/policy-epoch-3-trials.json';
const deliveryMetricScopePath = 'docs/engineering/delivery-metric-scope.json';
const requiredHarnessExactPaths = [
  'apps/web/src/i18n/lazy-catalog-output.ts',
  agentEvalHarnessInventoryPath,
];
const expectedAgentEvalPolicyAnchor = {
  schema_version: 1,
  policy_epoch: 2,
  authorized_task: 'separate-feature-evidence',
  reason:
    'Separate ordinary feature-maintained contract, tenancy, and verifier-test evidence from protected agent instructions and evaluator policy.',
};
const expectedAgentEvalPolicyBootstrapChanges = [
  'evals/agent/harness-paths.json',
  'evals/agent/policy-anchor.json',
  'scripts/verify-delivery-quality.js',
  'scripts/verify.sh',
];
const expectedAgentEvalPolicyEpoch3RequiredGates = [
  'architecture',
  'compose',
  'supply-chain',
  'reproducible',
];
const expectedAgentEvalPolicyEpoch3TransitionProtectedChanges = [
  'docs/engineering/delivery-quality.md',
  'evals/agent/harness-paths.json',
  agentEvalPolicyEpoch3TrialsPath,
  agentEvalPolicyEpoch3Path,
  'scripts/verify-delivery-quality.js',
  'scripts/verify.sh',
];
const expectedAgentEvalPolicyEpoch3TrialCases = [
  { id: 'compose-only', changed_paths: ['compose.yaml'] },
  {
    id: 'compose-with-product-source',
    changed_paths: ['compose.yaml', 'apps/server/src/index.ts'],
  },
  {
    id: 'compose-with-dockerfile',
    changed_paths: ['compose.yaml', 'docker/Dockerfile'],
  },
  {
    id: 'compose-with-verifier',
    changed_paths: ['compose.yaml', 'scripts/verify-delivery-quality.js'],
  },
  {
    id: 'compose-with-nested-agents',
    changed_paths: ['compose.yaml', 'nested/AGENTS.md'],
  },
];
const expectedAgentEvalPolicyEpoch3HarnessInventory = {
  schema_version: 1,
  basenames: ['AGENTS.md'],
  exact_paths: [
    '.dockerignore',
    '.gitignore',
    '.npmrc',
    '.prettierignore',
    '.prettierrc.json',
    'apps/server/package.json',
    'apps/server/tsconfig.build.json',
    'apps/server/tsconfig.json',
    'apps/web/orval.config.ts',
    'apps/web/package.json',
    'apps/web/playwright.config.ts',
    'apps/web/src/i18n/lazy-catalog-output.ts',
    'apps/web/tsconfig.json',
    'apps/web/vite.config.ts',
    'docker/Dockerfile',
    'docs/engineering/agent-development.md',
    'docs/engineering/delivery-metric-scope.json',
    'docs/engineering/delivery-quality.md',
    'docs/engineering/verification-gates.json',
    'eslint.config.js',
    'evals/agent/harness-paths.json',
    'package.json',
    'pnpm-lock.yaml',
    'pnpm-workspace.yaml',
    'scripts/trivy-image-secret-exceptions.json',
    'tsconfig.base.json',
    'tsconfig.json',
    'vitest.config.ts',
  ],
  file_prefixes: ['compose.', 'docker-compose.'],
  path_prefixes: ['.github/workflows/', 'evals/', 'scripts/'],
};
const featureMaintainedDeploymentPaths = new Set(['compose.yaml']);
const featureMaintainedHarnessTestPaths = new Set([
  'scripts/verify-delivery-quality.test.js',
  'scripts/verify-harness.test.sh',
  'scripts/verify-tenancy-conformance.test.js',
]);
const scannerContracts = {
  filesystem: {
    artifact_name: '/snapshot',
    artifact_type: 'filesystem',
    coverage: [{ class: 'lang-pkgs', type: 'pnpm', target_suffix: 'pnpm-lock.yaml' }],
  },
  container: {
    artifact_name: '/scan/release-image.tar',
    artifact_type: 'container_image',
    coverage: [
      { class: 'os-pkgs', type: 'debian' },
      { class: 'lang-pkgs', type: 'node-pkg' },
    ],
  },
  'secret-canary': {
    artifact_name: '/canary',
    artifact_type: 'filesystem',
    coverage: [{ class: 'secret' }],
  },
};

export function assertCleanTree(porcelainStatus) {
  if (porcelainStatus.trim() !== '') {
    throw new Error('working tree is not clean');
  }
}

function validateSecretExceptionPolicy(policy) {
  if (policy?.schema_version !== 1 || !Array.isArray(policy.exceptions)) {
    throw new Error('secret exception policy schema is not recognized');
  }
  const expectedFields = [
    'category',
    'match_sha256',
    'reason',
    'removal_condition',
    'rule_id',
    'severity',
    'start_line',
    'target_glob',
  ];
  const identities = new Set();
  for (const exception of policy.exceptions) {
    if (
      !exception ||
      JSON.stringify(Object.keys(exception).sort()) !== JSON.stringify(expectedFields) ||
      !['rule_id', 'category', 'severity', 'target_glob', 'reason', 'removal_condition'].every(
        (field) => typeof exception[field] === 'string' && exception[field].trim() !== '',
      ) ||
      !Number.isInteger(exception.start_line) ||
      !/^[0-9a-f]{64}$/.test(exception.match_sha256)
    ) {
      throw new Error('secret exception policy entry is invalid');
    }
    const identity = JSON.stringify(
      expectedFields
        .filter((field) => !['reason', 'removal_condition'].includes(field))
        .map((field) => exception[field]),
    );
    if (identities.has(identity)) throw new Error('secret exception policy entry is duplicated');
    identities.add(identity);
  }
}

function globMatches(pattern, value) {
  const expression = pattern
    .split('*')
    .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .join('.*');
  return new RegExp(`^${expression}$`).test(value);
}

function secretMatchesException(secret, result, exception) {
  if (typeof secret.Match !== 'string') return false;
  const fingerprint = createHash('sha256').update(secret.Match).digest('hex');
  return (
    exception.rule_id === secret.RuleID &&
    exception.category === secret.Category &&
    exception.severity === secret.Severity &&
    exception.start_line === secret.StartLine &&
    exception.match_sha256 === fingerprint &&
    typeof result.Target === 'string' &&
    globMatches(exception.target_glob, result.Target)
  );
}

function isPlainObject(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function validateScannerResult(result) {
  if (
    !isPlainObject(result) ||
    !['Target', 'Class'].every(
      (field) => typeof result[field] === 'string' && result[field].length > 0,
    ) ||
    (result.Class !== 'secret' && (typeof result.Type !== 'string' || result.Type.length === 0)) ||
    (result.Type !== undefined && typeof result.Type !== 'string') ||
    (result.Vulnerabilities !== undefined && !Array.isArray(result.Vulnerabilities)) ||
    (result.Secrets !== undefined && !Array.isArray(result.Secrets))
  ) {
    throw new Error('scanner report result is invalid');
  }
  for (const vulnerability of result.Vulnerabilities ?? []) {
    if (
      !isPlainObject(vulnerability) ||
      !['VulnerabilityID', 'Severity', 'PkgName', 'InstalledVersion', 'FixedVersion'].every(
        (field) => typeof vulnerability[field] === 'string',
      )
    ) {
      throw new Error('scanner vulnerability entry is invalid');
    }
  }
  for (const secret of result.Secrets ?? []) {
    if (
      !isPlainObject(secret) ||
      !['RuleID', 'Category', 'Severity', 'Match'].every(
        (field) => typeof secret[field] === 'string',
      ) ||
      !Number.isInteger(secret.StartLine)
    ) {
      throw new Error('scanner secret entry is invalid');
    }
  }
}

export function summarizeTrivyReport(
  report,
  target,
  secretPolicy = emptySecretExceptionPolicy,
  expectedArtifactName,
) {
  const contract = scannerContracts[target];
  if (!isPlainObject(report) || report.SchemaVersion !== 2 || !Array.isArray(report.Results)) {
    throw new Error('scanner report schema is not recognized');
  }
  if (
    !contract ||
    report.ArtifactName !== (expectedArtifactName ?? contract.artifact_name) ||
    report.ArtifactType !== contract.artifact_type
  ) {
    throw new Error('scanner report artifact is not recognized');
  }
  validateSecretExceptionPolicy(secretPolicy);
  for (const result of report.Results) validateScannerResult(result);
  for (const expected of contract.coverage) {
    const covered = report.Results.some(
      (result) =>
        result.Class === expected.class &&
        (expected.type === undefined || result.Type === expected.type) &&
        (expected.target_suffix === undefined || result.Target.endsWith(expected.target_suffix)),
    );
    if (!covered) throw new Error('scanner report lacks required coverage');
  }
  const usedSecretExceptions = new Set();
  const summary = {
    schema_version: 1,
    target,
    vulnerabilities: { critical: 0, high: 0 },
    secrets: { total: 0, ignored: 0, findings: [] },
    findings: [],
  };

  const safeField = (value, fallback) => {
    if (typeof value !== 'string' || value === '') return fallback;
    return value.replace(/[^A-Za-z0-9@._:+,~/-]/g, '?').slice(0, 120);
  };

  for (const result of report.Results ?? []) {
    for (const vulnerability of result.Vulnerabilities ?? []) {
      if (vulnerability.Severity === 'CRITICAL') {
        summary.vulnerabilities.critical += 1;
      } else if (vulnerability.Severity === 'HIGH') {
        summary.vulnerabilities.high += 1;
      }
      if (['CRITICAL', 'HIGH'].includes(vulnerability.Severity)) {
        summary.findings.push({
          id: safeField(vulnerability.VulnerabilityID, 'unidentified'),
          package: safeField(vulnerability.PkgName, 'unknown'),
          installed_version: safeField(vulnerability.InstalledVersion, 'unknown'),
          fixed_version: safeField(vulnerability.FixedVersion, 'none'),
          severity: vulnerability.Severity,
        });
      }
    }
    for (const secret of result.Secrets ?? []) {
      const exceptionIndex = secretPolicy.exceptions.findIndex(
        (exception, index) =>
          !usedSecretExceptions.has(index) && secretMatchesException(secret, result, exception),
      );
      if (exceptionIndex !== -1) {
        usedSecretExceptions.add(exceptionIndex);
        summary.secrets.ignored += 1;
        continue;
      }
      summary.secrets.total += 1;
      summary.secrets.findings.push({
        rule_id: safeField(secret.RuleID, 'unknown'),
        category: safeField(secret.Category, 'unknown'),
        severity: safeField(secret.Severity, 'UNKNOWN'),
        target: safeField(result.Target, 'unknown'),
        start_line: Number.isInteger(secret.StartLine) ? secret.StartLine : null,
      });
    }
  }

  summary.findings.sort((left, right) =>
    `${left.severity}:${left.id}:${left.package}`.localeCompare(
      `${right.severity}:${right.id}:${right.package}`,
    ),
  );
  summary.secrets.findings.sort((left, right) =>
    `${left.target}:${left.start_line}:${left.rule_id}`.localeCompare(
      `${right.target}:${right.start_line}:${right.rule_id}`,
    ),
  );

  if (usedSecretExceptions.size !== secretPolicy.exceptions.length) {
    throw new Error('secret exception has no current finding');
  }

  return summary;
}

export function assertScanPolicy(summary) {
  const failures =
    summary.vulnerabilities.critical + summary.vulnerabilities.high + summary.secrets.total;
  if (failures > 0) {
    throw new Error(`${summary.target} scan policy failed`);
  }
}

export function assertSecretScannerCanary(summary) {
  if (summary.target !== 'secret-canary' || summary.secrets.total < 1) {
    throw new Error('private secret scanner canary was not detected');
  }
}

function valueAt(object, dottedPath) {
  return dottedPath.split('.').reduce((value, key) => value?.[key], object);
}

function comparableMetricPaths(metrics) {
  const paths = [
    'dependencies.production',
    'dependencies.development',
    'dependencies.resolved',
    'bundle.raw_bytes',
    'bundle.gzip_bytes',
  ];
  for (const moduleName of Object.keys(metrics.modules ?? {}).sort()) {
    for (const metric of [
      'complexity_max',
      'complexity_per_function_ppm',
      'complexity_decisions',
      'duplicated_windows',
      'duplication_ppm',
      'dead_files',
    ]) {
      paths.push(`modules.${moduleName}.${metric}`);
    }
  }
  return paths;
}

export function compareMetrics(previous, current) {
  const regressions = [];
  for (const metric of comparableMetricPaths(current)) {
    const baseline = valueAt(previous, metric);
    const measured = valueAt(current, metric);
    if (Number.isFinite(baseline) && Number.isFinite(measured) && measured > baseline) {
      regressions.push({ metric, baseline, current: measured });
    }
  }
  return regressions;
}

export function assertMetricRegressions(regressions, exceptions) {
  const expectedFields = [
    'baseline',
    'cleanup_plan',
    'current',
    'metric',
    'reason',
    'removal_issue',
  ];
  const identities = new Set();
  const exceptionsByMetric = new Map();
  for (const exception of exceptions) {
    if (
      !isPlainObject(exception) ||
      JSON.stringify(Object.keys(exception).sort()) !== JSON.stringify(expectedFields) ||
      !Number.isFinite(exception.baseline) ||
      !Number.isFinite(exception.current) ||
      !['metric', 'reason', 'cleanup_plan', 'removal_issue'].every(
        (field) => typeof exception[field] === 'string' && exception[field].trim().length > 0,
      )
    ) {
      throw new Error('metric exception entry is invalid');
    }
    const identity = `${exception.metric}\0${exception.baseline}\0${exception.current}`;
    if (identities.has(identity)) throw new Error('metric exception entry is duplicated');
    identities.add(identity);
    if (exception.current <= exception.baseline) {
      throw new Error('metric exception chain is invalid');
    }
    const metricExceptions = exceptionsByMetric.get(exception.metric) ?? [];
    metricExceptions.push(exception);
    exceptionsByMetric.set(exception.metric, metricExceptions);
  }
  const usedExceptions = new Set();
  for (const regression of regressions) {
    const metricExceptions = exceptionsByMetric.get(regression.metric) ?? [];
    if (metricExceptions.length === 0) {
      throw new Error('metric regression has no exact exception');
    }
    const outgoing = new Map();
    for (const exception of metricExceptions) {
      if (outgoing.has(exception.baseline)) {
        throw new Error('metric exception chain is invalid');
      }
      outgoing.set(exception.baseline, exception);
    }
    let cursor = regression.baseline;
    while (cursor < regression.current) {
      const exception = outgoing.get(cursor);
      if (!exception || exception.current > regression.current || usedExceptions.has(exception)) {
        throw new Error('metric exception chain is invalid');
      }
      usedExceptions.add(exception);
      cursor = exception.current;
    }
    if (cursor !== regression.current) {
      throw new Error('metric exception chain is invalid');
    }
  }
  if (usedExceptions.size !== exceptions.length) {
    throw new Error('metric exception has no current regression');
  }
}

export function validateMetricExceptionRegister(document) {
  if (
    !isPlainObject(document) ||
    JSON.stringify(Object.keys(document).sort()) !==
      JSON.stringify(['exceptions', 'schema_version']) ||
    document.schema_version !== 1 ||
    !Array.isArray(document.exceptions)
  ) {
    throw new Error('delivery exception register envelope is invalid');
  }
  return document.exceptions;
}

function metricsBaseline(metrics) {
  return {
    schema_version: 1,
    status: 'initial_baseline',
    algorithm_version: 4,
    metrics,
  };
}

export function assertMetricsBaseline(baseline, metrics) {
  if (!sameJson(baseline, metricsBaseline(metrics))) {
    throw new Error('delivery baseline does not reproduce current metrics');
  }
}

const sourceDirectoryBasenameExclusions = new Set(['.container-home', '.git', 'node_modules']);
const exactSourceDirectoryExclusions = new Set([
  'apps/server/dist',
  'apps/server/test',
  'apps/web/dist',
  'apps/web/src/api/generated',
  'apps/web/test',
]);

function walkFiles(root, accept, inventoryRoot = root) {
  if (!existsSync(root)) return [];
  const files = [];
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    const absolute = path.join(root, entry.name);
    if (entry.isDirectory()) {
      if (
        !sourceDirectoryBasenameExclusions.has(entry.name) &&
        !exactSourceDirectoryExclusions.has(relativePath(inventoryRoot, absolute))
      ) {
        files.push(...walkFiles(absolute, accept, inventoryRoot));
      }
    } else if (entry.isFile() && accept(absolute)) {
      files.push(absolute);
    }
  }
  return files.sort();
}

function walkAllFiles(root) {
  if (!existsSync(root)) return [];
  const files = [];
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    const absolute = path.join(root, entry.name);
    if (entry.isDirectory()) {
      files.push(...walkAllFiles(absolute));
    } else if (entry.isFile()) {
      files.push(absolute);
    } else {
      throw new Error('web bundle contains an unsupported asset type');
    }
  }
  return files.sort();
}

function walkRegularFiles(root) {
  if (!existsSync(root)) return [];
  const files = [];
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    const absolute = path.join(root, entry.name);
    if (entry.isDirectory()) files.push(...walkRegularFiles(absolute));
    else if (entry.isFile()) files.push(absolute);
  }
  return files.sort();
}

function isProductionSource(file) {
  return (
    /\.(?:css|js|sql|ts|tsx|sh)$/.test(file) &&
    !/\.(?:test|spec)\.(?:css|js|sql|ts|tsx|sh)$/.test(file)
  );
}

function isTestSource(file) {
  return /\.(?:test|spec)\.(?:css|js|sql|ts|tsx|sh)$/.test(file);
}

function pathIsInside(file, root) {
  return file.startsWith(`${root}/`);
}

function relativePath(root, file) {
  return path.relative(root, file).split(path.sep).join('/');
}

export function discoverMetricScope(root = repoRoot, scopeDocument) {
  const scope =
    scopeDocument ?? JSON.parse(readFileSync(path.join(root, deliveryMetricScopePath), 'utf8'));
  const modules = Array.isArray(scope?.modules) ? scope.modules : [];
  const sourceRoots = modules.flatMap((module) =>
    Array.isArray(module?.source_roots) ? module.source_roots : [],
  );
  const sourceFiles = modules.flatMap((module) =>
    Array.isArray(module?.source_files) ? module.source_files : [],
  );
  const shippedFiles = [
    ...sourceRoots.flatMap((sourceRoot) => walkRegularFiles(path.join(root, sourceRoot))),
    ...sourceFiles.map((file) => path.join(root, file)).filter((file) => existsSync(file)),
  ]
    .map((file) => relativePath(root, file))
    .filter((file, index, files) => files.indexOf(file) === index)
    .sort();
  const unmeasuredRoots = Array.isArray(scope?.unmeasured_source_roots)
    ? scope.unmeasured_source_roots
    : [];
  const nonRuntimeFiles = new Set(
    Array.isArray(scope?.non_runtime_files) ? scope.non_runtime_files : [],
  );
  const productionSources = shippedFiles.filter(
    (file) =>
      isProductionSource(file) &&
      !nonRuntimeFiles.has(file) &&
      !unmeasuredRoots.some((sourceRoot) => pathIsInside(file, sourceRoot)),
  );
  return {
    workspace_manifests: walkFiles(root, (file) => path.basename(file) === 'package.json').map(
      (file) => relativePath(root, file),
    ),
    shipped_files: shippedFiles,
    production_sources: productionSources,
  };
}

function validateRelativeInventoryPath(value) {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    !value.startsWith('/') &&
    !value.includes('..') &&
    !value.includes('\\')
  );
}

export function validateMetricScope(scope, discovered) {
  if (
    !isPlainObject(scope) ||
    scope.schema_version !== 1 ||
    !Array.isArray(scope.workspace_manifests) ||
    !Array.isArray(scope.non_runtime_workspaces) ||
    !Array.isArray(scope.non_runtime_files) ||
    !Array.isArray(scope.unmeasured_source_roots) ||
    !Array.isArray(scope.bundle_asset_extensions) ||
    !Array.isArray(scope.modules) ||
    !isPlainObject(discovered) ||
    !Array.isArray(discovered.workspace_manifests) ||
    !Array.isArray(discovered.shipped_files) ||
    !Array.isArray(discovered.production_sources)
  ) {
    throw new Error('delivery metric scope schema is invalid');
  }
  const exactFields = [
    'bundle_asset_extensions',
    'modules',
    'non_runtime_files',
    'non_runtime_workspaces',
    'schema_version',
    'unmeasured_source_roots',
    'workspace_manifests',
  ];
  if (JSON.stringify(Object.keys(scope).sort()) !== JSON.stringify(exactFields)) {
    throw new Error('delivery metric scope schema is invalid');
  }
  for (const list of [
    scope.workspace_manifests,
    scope.non_runtime_workspaces,
    scope.non_runtime_files,
    scope.unmeasured_source_roots,
    discovered.workspace_manifests,
    discovered.shipped_files,
    discovered.production_sources,
  ]) {
    if (new Set(list).size !== list.length || !list.every(validateRelativeInventoryPath)) {
      throw new Error('delivery metric workspace inventory is invalid');
    }
  }
  if (
    JSON.stringify([...scope.workspace_manifests].sort()) !==
    JSON.stringify([...discovered.workspace_manifests].sort())
  ) {
    throw new Error('metric scope does not classify every workspace manifest');
  }
  const workspaceSet = new Set(scope.workspace_manifests);
  if (
    scope.non_runtime_workspaces.some(
      (manifest) => manifest === 'package.json' || !workspaceSet.has(manifest),
    )
  ) {
    throw new Error('delivery metric non-runtime workspace inventory is invalid');
  }
  if (
    new Set(scope.bundle_asset_extensions).size !== scope.bundle_asset_extensions.length ||
    !scope.bundle_asset_extensions.every(
      (extension) => typeof extension === 'string' && /^\.[a-z0-9]+$/.test(extension),
    )
  ) {
    throw new Error('delivery metric bundle inventory is invalid');
  }

  const moduleNames = new Set();
  for (const module of scope.modules) {
    if (
      !isPlainObject(module) ||
      JSON.stringify(Object.keys(module).sort()) !==
        JSON.stringify(['entry_points', 'name', 'source_files', 'source_roots']) ||
      typeof module.name !== 'string' ||
      !/^[a-z][a-z0-9-]*$/.test(module.name) ||
      !['source_roots', 'source_files', 'entry_points'].every(
        (field) =>
          Array.isArray(module[field]) &&
          new Set(module[field]).size === module[field].length &&
          module[field].every(validateRelativeInventoryPath),
      )
    ) {
      throw new Error('delivery metric module inventory is invalid');
    }
    if (moduleNames.has(module.name)) throw new Error('delivery metric module is duplicated');
    moduleNames.add(module.name);
  }

  const nonRuntimeWorkspaces = new Set(scope.non_runtime_workspaces);
  for (const manifest of scope.workspace_manifests) {
    if (manifest === 'package.json') continue;
    const workspaceRoot = path.posix.dirname(manifest);
    const owners = scope.modules.filter((module) =>
      module.source_roots.some(
        (sourceRoot) => sourceRoot === workspaceRoot || pathIsInside(sourceRoot, workspaceRoot),
      ),
    );
    const classifications = owners.length + (nonRuntimeWorkspaces.has(manifest) ? 1 : 0);
    if (classifications !== 1) {
      throw new Error('metric scope does not classify every non-root workspace');
    }
  }

  const sourceSet = new Set(discovered.production_sources);
  const shippedSet = new Set(discovered.shipped_files);
  const nonRuntimeFiles = new Set(scope.non_runtime_files);
  if ([...nonRuntimeFiles].some((file) => !shippedSet.has(file))) {
    throw new Error('delivery metric non-runtime file inventory is invalid');
  }
  for (const sourceRoot of scope.unmeasured_source_roots) {
    const owners = scope.modules.filter((module) =>
      module.source_roots.some(
        (declaredRoot) => sourceRoot === declaredRoot || pathIsInside(sourceRoot, declaredRoot),
      ),
    );
    if (
      owners.length !== 1 ||
      !discovered.shipped_files.some((file) => pathIsInside(file, sourceRoot))
    ) {
      throw new Error('delivery metric unmeasured source inventory is invalid');
    }
  }
  for (const file of shippedSet) {
    const classifications =
      (sourceSet.has(file) ? 1 : 0) +
      (isTestSource(file) ? 1 : 0) +
      (nonRuntimeFiles.has(file) ? 1 : 0) +
      (scope.unmeasured_source_roots.some((sourceRoot) => pathIsInside(file, sourceRoot)) ? 1 : 0);
    if (classifications !== 1) {
      throw new Error('metric scope does not classify every shipped file');
    }
  }
  for (const file of sourceSet) {
    if (!shippedSet.has(file)) {
      throw new Error('delivery metric production source inventory is invalid');
    }
    const owners = scope.modules.filter(
      (module) =>
        module.source_files.includes(file) ||
        module.source_roots.some((root) => file.startsWith(`${root}/`)),
    );
    if (owners.length !== 1)
      throw new Error('metric scope does not classify every production source');
  }
  for (const module of scope.modules) {
    for (const root of module.source_roots) {
      if (![...sourceSet].some((file) => file.startsWith(`${root}/`))) {
        throw new Error('delivery metric source root has no production source');
      }
    }
    for (const file of [...module.source_files, ...module.entry_points]) {
      if (!sourceSet.has(file)) throw new Error('delivery metric source entry is not discovered');
      const owned =
        module.source_files.includes(file) ||
        module.source_roots.some((root) => file.startsWith(`${root}/`));
      if (!owned) throw new Error('delivery metric entry point is outside its module');
    }
  }
}

function productionLineCount(source) {
  let blockComment = false;
  let count = 0;
  for (const rawLine of source.split('\n')) {
    let line = rawLine.trim();
    if (blockComment) {
      const end = line.indexOf('*/');
      if (end === -1) continue;
      line = line.slice(end + 2).trim();
      blockComment = false;
    }
    while (line.startsWith('/*')) {
      const end = line.indexOf('*/', 2);
      if (end === -1) {
        blockComment = true;
        line = '';
        break;
      }
      line = line.slice(end + 2).trim();
    }
    if (
      line !== '' &&
      !line.startsWith('//') &&
      !line.startsWith('--') &&
      !line.startsWith('#') &&
      !line.startsWith('*')
    ) {
      count += 1;
    }
  }
  return count;
}

function sourceKind(file) {
  if (file.endsWith('.tsx')) return ts.ScriptKind.TSX;
  if (file.endsWith('.ts')) return ts.ScriptKind.TS;
  return ts.ScriptKind.JS;
}

function shellWordAt(source, index, word) {
  const before = source[index - 1] ?? '';
  const after = source[index + word.length] ?? '';
  return (
    source.startsWith(word, index) &&
    (before === '' || /[\s;|&()<>]/.test(before)) &&
    (after === '' || /[\s;|&()<>]/.test(after))
  );
}

function shellCommandListWord(source, index) {
  for (const word of [
    'if',
    'then',
    'elif',
    'else',
    'for',
    'while',
    'until',
    'do',
    'time',
    'coproc',
  ]) {
    if (shellWordAt(source, index, word)) return word;
  }
  return '';
}

function shellOpenParenthesisStartsCommand(source, index, commandPosition) {
  if (commandPosition) return true;
  return '<>'.includes(source[index - 1] ?? '');
}

function shellHeredocAt(source, index) {
  if (
    source[index - 1] === '<' ||
    !source.startsWith('<<', index) ||
    source.startsWith('<<<', index)
  ) {
    return undefined;
  }
  let cursor = index + 2;
  let stripTabs = false;
  if (source[cursor] === '-') {
    stripTabs = true;
    cursor += 1;
  }
  while (source[cursor] === ' ' || source[cursor] === '\t') cursor += 1;
  let delimiter = '';
  let quote = '';
  let consumed = false;
  while (cursor < source.length) {
    const character = source[cursor];
    if (quote !== '') {
      if (character === quote) quote = '';
      else if (quote === '"' && character === '\\' && source[cursor + 1] !== undefined) {
        delimiter += source[cursor + 1];
        cursor += 2;
        consumed = true;
        continue;
      } else delimiter += character;
      cursor += 1;
      consumed = true;
      continue;
    }
    if (character === "'" || character === '"') {
      quote = character;
      consumed = true;
      cursor += 1;
      continue;
    }
    if (character === '\\' && source[cursor + 1] !== undefined) {
      delimiter += source[cursor + 1];
      cursor += 2;
      consumed = true;
      continue;
    }
    if (/[\s;|&()<>]/.test(character)) break;
    delimiter += character;
    cursor += 1;
    consumed = true;
  }
  if (!consumed || quote !== '' || delimiter === '') return undefined;
  return { delimiter, end: cursor, stripTabs };
}

function shellLexicalMetrics(source) {
  const lineCount = source.split('\n').length;
  const caseArms = Array(lineCount).fill(0);
  const decisions = Array(lineCount).fill(0);
  const structural = Array.from(source, (character) => (character === '\n' ? '\n' : ' '));
  const contexts = [
    {
      type: 'shell',
      kind: 'root',
      frames: [],
      parenthesisDepth: 0,
      quote: '',
      commandPosition: true,
    },
  ];
  const pendingHeredocs = [];
  let activeHeredoc;
  let index = 0;
  let line = 0;

  const preserve = (start, end) => {
    for (let cursor = start; cursor < end; cursor += 1) {
      if (source[cursor] !== '\n') structural[cursor] = source[cursor];
    }
  };
  const pushShellSubstitution = () => {
    contexts.push({
      type: 'shell',
      kind: 'substitution',
      frames: [],
      parenthesisDepth: 0,
      quote: '',
      commandPosition: true,
    });
  };
  const pushArithmetic = () => {
    contexts.push({ type: 'arithmetic', parenthesisDepth: 0, quote: '' });
  };

  while (index < source.length) {
    if (activeHeredoc && (index === 0 || source[index - 1] === '\n')) {
      const newline = source.indexOf('\n', index);
      const lineEnd = newline === -1 ? source.length : newline;
      const rawLine = source.slice(index, lineEnd);
      const candidate = activeHeredoc.stripTabs ? rawLine.replace(/^\t+/, '') : rawLine;
      if (candidate === activeHeredoc.delimiter) activeHeredoc = undefined;
      index = lineEnd;
      if (newline !== -1) {
        index += 1;
        line += 1;
        const context = contexts.at(-1);
        if (context?.type === 'shell') context.commandPosition = true;
        if (!activeHeredoc && pendingHeredocs.length > 0) {
          activeHeredoc = pendingHeredocs.shift();
        }
      }
      continue;
    }

    const context = contexts.at(-1);
    const character = source[index];
    if (context.type === 'arithmetic') {
      if (context.quote !== '') {
        if (context.quote === '"' && source.startsWith('$((', index)) {
          pushArithmetic();
          index += 3;
          continue;
        }
        if (context.quote === '"' && source.startsWith('$(', index)) {
          pushShellSubstitution();
          index += 2;
          continue;
        }
        if (character === context.quote) context.quote = '';
        else if (context.quote === '"' && character === '\\') {
          if (source[index + 1] === '\n') line += 1;
          index += 2;
          continue;
        }
        if (character === '\n') line += 1;
        index += 1;
        continue;
      }
      if (character === "'" || character === '"') {
        context.quote = character;
        index += 1;
        continue;
      }
      if (character === '\\') {
        if (source[index + 1] === '\n') line += 1;
        index += 2;
        continue;
      }
      if (source.startsWith('$((', index)) {
        pushArithmetic();
        index += 3;
        continue;
      }
      if (source.startsWith('$(', index)) {
        pushShellSubstitution();
        index += 2;
        continue;
      }
      if (source.startsWith('))', index) && context.parenthesisDepth === 0) {
        contexts.pop();
        index += 2;
        continue;
      }
      if (character === '(') context.parenthesisDepth += 1;
      else if (character === ')' && context.parenthesisDepth > 0) context.parenthesisDepth -= 1;
      else if (character === '\n') line += 1;
      index += 1;
      continue;
    }

    const frame = context.frames.at(-1);
    const bodyPhase = !frame || frame.phase === 'body';
    if (context.quote !== '') {
      if (context.quote === '"' && source.startsWith('$((', index)) {
        pushArithmetic();
        index += 3;
        continue;
      }
      if (context.quote === '"' && source.startsWith('$(', index)) {
        pushShellSubstitution();
        index += 2;
        continue;
      }
      if (character === context.quote) context.quote = '';
      else if (context.quote === '"' && character === '\\') {
        if (source[index + 1] === '\n') line += 1;
        index += 2;
        continue;
      }
      if (character === '\n') line += 1;
      index += 1;
      continue;
    }
    if (character === '\n') {
      line += 1;
      context.commandPosition = true;
      index += 1;
      if (pendingHeredocs.length > 0) activeHeredoc = pendingHeredocs.shift();
      continue;
    }
    if (character === "'" || character === '"') {
      if (bodyPhase) context.commandPosition = false;
      context.quote = character;
      index += 1;
      continue;
    }
    if (character === '\\') {
      if (source[index + 1] === '\n') line += 1;
      else if (bodyPhase) context.commandPosition = false;
      index += 2;
      continue;
    }
    if (character === '#' && (index === 0 || /[\s;|&()]/.test(source[index - 1] ?? ''))) {
      while (index < source.length && source[index] !== '\n') index += 1;
      continue;
    }
    const heredoc = shellHeredocAt(source, index);
    if (heredoc) {
      preserve(index, heredoc.end);
      pendingHeredocs.push(heredoc);
      index = heredoc.end;
      continue;
    }
    if (source.startsWith('$((', index)) {
      if (bodyPhase) context.commandPosition = false;
      pushArithmetic();
      index += 3;
      continue;
    }
    if (source.startsWith('$(', index)) {
      if (bodyPhase) context.commandPosition = false;
      if (frame?.phase === 'pattern') frame.patternStarted = true;
      pushShellSubstitution();
      index += 2;
      continue;
    }
    if (bodyPhase && context.commandPosition && source.startsWith('((', index)) {
      context.commandPosition = false;
      pushArithmetic();
      index += 2;
      continue;
    }
    if (
      context.kind === 'substitution' &&
      character === ')' &&
      context.frames.length === 0 &&
      context.parenthesisDepth === 0
    ) {
      contexts.pop();
      index += 1;
      continue;
    }

    if (frame?.phase === 'header') {
      preserve(index, index + 1);
      if (shellWordAt(source, index, 'in')) {
        preserve(index, index + 2);
        frame.phase = 'pattern';
        frame.patternStarted = false;
        index += 2;
      } else index += 1;
      continue;
    }
    if (frame?.phase === 'pattern') {
      preserve(index, index + 1);
      if (!frame.patternStarted && /\s/.test(character)) {
        index += 1;
        continue;
      }
      if (!frame.patternStarted && shellWordAt(source, index, 'esac')) {
        preserve(index, index + 4);
        context.frames.pop();
        context.commandPosition = false;
        index += 4;
        continue;
      }
      if (!frame.patternStarted) {
        frame.patternStarted = true;
        if (character === '(') {
          index += 1;
          continue;
        }
      }
      if (character === '(' && '?*+@!'.includes(source[index - 1] ?? '')) {
        frame.patternDepth += 1;
      } else if (character === ')') {
        if (frame.patternDepth > 0) frame.patternDepth -= 1;
        else {
          caseArms[line] += 1;
          frame.phase = 'body';
          context.commandPosition = true;
        }
      }
      index += 1;
      continue;
    }

    if (frame && context.commandPosition && shellWordAt(source, index, 'case')) {
      preserve(index, index + 4);
      context.frames.push({ phase: 'header', patternDepth: 0, patternStarted: false });
      context.commandPosition = false;
      index += 4;
      continue;
    }
    if (frame && context.commandPosition && shellWordAt(source, index, 'esac')) {
      preserve(index, index + 4);
      context.frames.pop();
      context.commandPosition = false;
      index += 4;
      continue;
    }
    if (
      frame &&
      (source.startsWith(';;&', index) ||
        source.startsWith(';;', index) ||
        source.startsWith(';&', index))
    ) {
      const length = source.startsWith(';;&', index) ? 3 : 2;
      preserve(index, index + length);
      frame.phase = 'pattern';
      frame.patternDepth = 0;
      frame.patternStarted = false;
      index += length;
      continue;
    }
    if (!frame && context.commandPosition && shellWordAt(source, index, 'case')) {
      preserve(index, index + 4);
      context.frames.push({ phase: 'header', patternDepth: 0, patternStarted: false });
      context.commandPosition = false;
      index += 4;
      continue;
    }
    if (source.startsWith('&&', index) || source.startsWith('||', index)) {
      preserve(index, index + 2);
      decisions[line] += 1;
      context.commandPosition = true;
      index += 2;
      continue;
    }
    const commandListWord = context.commandPosition ? shellCommandListWord(source, index) : '';
    if (commandListWord !== '') {
      preserve(index, index + commandListWord.length);
      if (['if', 'elif', 'for', 'while', 'until'].includes(commandListWord)) {
        decisions[line] += 1;
      }
      context.commandPosition = true;
      index += commandListWord.length;
      continue;
    }
    if (character === '(' && context.kind === 'substitution') {
      preserve(index, index + 1);
      context.parenthesisDepth += 1;
      if (shellOpenParenthesisStartsCommand(source, index, context.commandPosition)) {
        context.commandPosition = true;
      } else context.commandPosition = false;
      index += 1;
      continue;
    }
    preserve(index, index + 1);
    if (/\s/.test(character)) index += 1;
    else if (
      /[;|&{]/.test(character) ||
      (character === '(' &&
        shellOpenParenthesisStartsCommand(source, index, context.commandPosition))
    ) {
      context.commandPosition = true;
      index += 1;
    } else if (character === ')' && context.kind === 'substitution') {
      if (context.parenthesisDepth > 0) context.parenthesisDepth -= 1;
      context.commandPosition = false;
      index += 1;
    } else if (context.commandPosition && character === '!') {
      index += 1;
    } else {
      context.commandPosition = false;
      index += 1;
    }
  }
  return {
    caseArms,
    decisions,
    structuralSource: structural.join(''),
  };
}

function shellComplexities(source) {
  const complexities = [1];
  const functionStack = [];
  const { caseArms, decisions, structuralSource } = shellLexicalMetrics(source);
  const lines = structuralSource.split('\n');
  for (const [lineIndex, line] of lines.entries()) {
    const lineComplexity = caseArms[lineIndex] + decisions[lineIndex];
    const functionStart = line.match(/^\s*[_a-zA-Z][_a-zA-Z0-9]*\(\)\s*([({])/);
    if (functionStart) {
      const unit = complexities.length;
      const close = functionStart[1] === '{' ? '}' : ')';
      complexities.push(1 + lineComplexity);
      functionStack.push({ close, unit });
      if (line.trimEnd().endsWith(close)) functionStack.pop();
      continue;
    }
    const current = functionStack.at(-1)?.unit ?? 0;
    complexities[current] += lineComplexity;
    if (functionStack.length > 0 && line.trim() === functionStack.at(-1).close) {
      functionStack.pop();
    }
  }
  return complexities;
}

export function functionComplexities(file, source) {
  if (file.endsWith('.css') || file.endsWith('.sql')) return [];
  if (file.endsWith('.sh')) {
    return shellComplexities(source);
  }

  const sourceFile = ts.createSourceFile(
    file,
    source,
    ts.ScriptTarget.Latest,
    true,
    sourceKind(file),
  );
  function complexityOf(root) {
    let complexity = 1;
    function visit(node) {
      if (node !== root && ts.isFunctionLike(node)) return;
      if (
        ts.isIfStatement(node) ||
        ts.isIterationStatement(node, false) ||
        ts.isCaseClause(node) ||
        ts.isCatchClause(node) ||
        ts.isConditionalExpression(node)
      ) {
        complexity += 1;
      } else if (
        ts.isBinaryExpression(node) &&
        [
          ts.SyntaxKind.AmpersandAmpersandToken,
          ts.SyntaxKind.AmpersandAmpersandEqualsToken,
          ts.SyntaxKind.BarBarToken,
          ts.SyntaxKind.BarBarEqualsToken,
          ts.SyntaxKind.QuestionQuestionToken,
          ts.SyntaxKind.QuestionQuestionEqualsToken,
        ].includes(node.operatorToken.kind)
      ) {
        complexity += 1;
      }
      ts.forEachChild(node, visit);
    }
    visit(root);
    return complexity;
  }

  const complexities = [complexityOf(sourceFile)];

  function collect(node) {
    if (ts.isFunctionLike(node) && node.body) {
      complexities.push(complexityOf(node));
    }
    ts.forEachChild(node, collect);
  }
  collect(sourceFile);
  return complexities;
}

function normalizedTokens(source) {
  const tokens =
    source.match(
      /[A-Za-z_$][A-Za-z0-9_$]*|\d+(?:\.\d+)?|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^\s]/g,
    ) ?? [];
  return tokens.map((token) => {
    if (/^[A-Za-z_$]/.test(token)) return 'identifier';
    if (/^\d/.test(token)) return 'number';
    if (/^["']/.test(token)) return 'literal';
    return token;
  });
}

export function duplicationMetrics(fileSources) {
  const windowSize = 50;
  const fingerprints = new Map();
  let windows = 0;
  for (const [file, source] of fileSources) {
    const tokens = normalizedTokens(source);
    for (let index = 0; index + windowSize <= tokens.length; index += 1) {
      const digest = createHash('sha256')
        .update(tokens.slice(index, index + windowSize).join('\0'))
        .digest('hex');
      const fingerprint = fingerprints.get(digest) ?? { occurrences: 0, owners: new Set() };
      fingerprint.occurrences += 1;
      fingerprint.owners.add(file);
      fingerprints.set(digest, fingerprint);
      windows += 1;
    }
  }
  const duplicated = [...fingerprints.values()].reduce(
    (total, fingerprint) => total + (fingerprint.owners.size > 1 ? fingerprint.occurrences - 1 : 0),
    0,
  );
  return {
    duplicated_windows: duplicated,
    duplication_ppm: windows === 0 ? 0 : Math.round((duplicated * 1_000_000) / windows),
  };
}

function relativeImports(file, source) {
  const sourceFile = ts.createSourceFile(
    file,
    source,
    ts.ScriptTarget.Latest,
    true,
    sourceKind(file),
  );
  const imports = [];
  function visit(node) {
    if (
      (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
      node.moduleSpecifier &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      imports.push(node.moduleSpecifier.text);
    } else if (
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword &&
      node.arguments.length === 1 &&
      ts.isStringLiteral(node.arguments[0])
    ) {
      imports.push(node.arguments[0].text);
    }
    ts.forEachChild(node, visit);
  }
  visit(sourceFile);
  return imports.filter((specifier) => specifier.startsWith('.'));
}

function resolveImport(from, specifier, knownFiles) {
  const base = path.resolve(path.dirname(from), specifier.replace(/\.js$/, ''));
  for (const candidate of [
    base,
    `${base}.ts`,
    `${base}.tsx`,
    `${base}.js`,
    path.join(base, 'index.ts'),
    path.join(base, 'index.tsx'),
    path.join(base, 'index.js'),
  ]) {
    if (knownFiles.has(candidate)) return candidate;
  }
  return null;
}

export function deadFileCount(files, fileSources, entries) {
  const knownFiles = new Set(files);
  const reachable = new Set();
  const pending = [...new Set(entries)].filter((entry) => knownFiles.has(entry));
  while (pending.length > 0) {
    const current = pending.pop();
    if (!current || reachable.has(current)) continue;
    reachable.add(current);
    if (current.endsWith('.sh')) continue;
    for (const specifier of relativeImports(current, fileSources.get(current) ?? '')) {
      const imported = resolveImport(current, specifier, knownFiles);
      if (imported && !reachable.has(imported)) pending.push(imported);
    }
  }
  // SQL and ambient TypeScript declarations are not loaded through runtime imports.
  return files.filter(
    (file) => !file.endsWith('.sql') && !file.endsWith('.d.ts') && !reachable.has(file),
  ).length;
}

export function measureModule(module, root, productionSources) {
  const files = Array.isArray(productionSources)
    ? productionSources
        .filter(
          (file) =>
            module.source_files.includes(file) ||
            module.source_roots.some((sourceRoot) => pathIsInside(file, sourceRoot)),
        )
        .map((file) => path.join(root, file))
        .sort()
    : [
        ...new Set([
          ...module.source_roots.flatMap((sourceRoot) =>
            walkFiles(path.join(root, sourceRoot), isProductionSource, root),
          ),
          ...module.source_files.map((file) => path.join(root, file)),
        ]),
      ].sort();
  const fileSources = new Map(files.map((file) => [file, readFileSync(file, 'utf8')]));
  const complexities = [...fileSources].flatMap(([file, source]) =>
    functionComplexities(file, source),
  );
  const totalComplexity = complexities.reduce((sum, value) => sum + value, 0);
  const duplication = duplicationMetrics(fileSources);
  return {
    files: files.length,
    production_lines: [...fileSources.values()].reduce(
      (sum, source) => sum + productionLineCount(source),
      0,
    ),
    functions: complexities.length,
    complexity_total: totalComplexity,
    complexity_decisions: totalComplexity - complexities.length,
    complexity_max: Math.max(...complexities, 0),
    complexity_per_function_ppm:
      complexities.length === 0
        ? 0
        : Math.round((totalComplexity * 1_000_000) / complexities.length),
    ...duplication,
    dead_files: deadFileCount(
      files,
      fileSources,
      module.entry_points.map((file) => path.join(root, file)),
    ),
  };
}

function countResolvedPackages(lockfile) {
  let inSnapshots = false;
  let count = 0;
  for (const line of lockfile.split('\n')) {
    if (line === 'snapshots:') {
      inSnapshots = true;
      continue;
    }
    if (inSnapshots && /^\S/.test(line)) break;
    if (inSnapshots && /^ {2}\S.*:(?:\s+\{\})?\s*$/.test(line)) count += 1;
  }
  return count;
}

function dependencyMetrics(root, manifestPaths) {
  const manifests = manifestPaths.map((file) =>
    JSON.parse(readFileSync(path.join(root, file), 'utf8')),
  );
  const production = new Set();
  const development = new Set();
  for (const manifest of manifests) {
    Object.keys(manifest.dependencies ?? {}).forEach((name) => production.add(name));
    Object.keys(manifest.devDependencies ?? {}).forEach((name) => development.add(name));
  }
  return {
    production: production.size,
    development: development.size,
    resolved: countResolvedPackages(readFileSync(path.join(root, 'pnpm-lock.yaml'), 'utf8')),
  };
}

export function measureBundleDirectory(root, allowedExtensions) {
  const assets = walkAllFiles(root);
  const allowed = new Set(allowedExtensions);
  if (assets.some((file) => !allowed.has(path.extname(file).toLowerCase()))) {
    throw new Error('web bundle contains an unclassified asset type');
  }
  let rawBytes = 0;
  let gzipBytes = 0;
  for (const file of assets) {
    const content = readFileSync(file);
    rawBytes += content.length;
    gzipBytes += gzipSync(content, { level: 9, mtime: 0 }).length;
  }
  if (assets.length === 0) {
    throw new Error('web bundle is missing; run the build before measuring');
  }
  return { assets: assets.length, raw_bytes: rawBytes, gzip_bytes: gzipBytes };
}

export function measureRepository(root = repoRoot) {
  const scope = JSON.parse(readFileSync(path.join(root, deliveryMetricScopePath), 'utf8'));
  const discovered = discoverMetricScope(root, scope);
  validateMetricScope(scope, discovered);
  return {
    dependencies: dependencyMetrics(root, scope.workspace_manifests),
    bundle: measureBundleDirectory(path.join(root, 'apps/web/dist'), scope.bundle_asset_extensions),
    modules: Object.fromEntries(
      scope.modules.map((module) => [
        module.name,
        measureModule(module, root, discovered.production_sources),
      ]),
    ),
  };
}

export function parseEvalGitEvidence(payload) {
  if (typeof payload !== 'string' || payload.includes('\r')) {
    throw new Error('agent-eval Git evidence is invalid');
  }
  let normalized = payload;
  if (normalized.endsWith('\n')) normalized = normalized.slice(0, -1);
  if (normalized.endsWith('\n')) throw new Error('agent-eval Git evidence is invalid');
  const evidence = new Map();
  for (const line of normalized === '' ? [] : normalized.split('\n')) {
    const [
      id,
      focusedCommit,
      cumulativeCandidatePresent,
      changedFiles,
      insertedLines,
      deletedLines,
      productionLinesAdded,
    ] = line.split('\t');
    const fields = line.split('\t');
    const counts = fields.slice(3);
    if (
      fields.length !== 7 ||
      !/^[a-z0-9][a-z0-9-]{0,63}$/.test(id) ||
      !['0', '1'].includes(focusedCommit) ||
      !['0', '1'].includes(cumulativeCandidatePresent) ||
      !counts.every((value) => /^(0|[1-9][0-9]*)$/.test(value)) ||
      counts.some((value) => !Number.isSafeInteger(Number(value))) ||
      evidence.has(id)
    ) {
      throw new Error('agent-eval Git evidence is invalid');
    }
    evidence.set(id, {
      focused_commit: focusedCommit === '1',
      cumulative_candidate_present: cumulativeCandidatePresent === '1',
      changed_files: Number.parseInt(changedFiles, 10),
      inserted_lines: Number.parseInt(insertedLines, 10),
      deleted_lines: Number.parseInt(deletedLines, 10),
      production_lines_added: Number.parseInt(productionLinesAdded, 10),
    });
  }
  return evidence;
}

export function parseChangedPathsEnvelope(envelope) {
  const invalid = () => {
    throw new Error('agent-eval changed-path evidence is invalid');
  };
  if (typeof envelope !== 'string' || !envelope.startsWith('hex-v1:')) invalid();
  const hex = envelope.slice('hex-v1:'.length);
  if (!/^(?:[0-9a-f]{2})*$/.test(hex)) invalid();
  if (hex === '') return [];

  const bytes = Buffer.from(hex, 'hex');
  if (bytes.at(-1) !== 0) invalid();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  const changedPaths = [];
  let start = 0;
  for (let index = 0; index < bytes.length; index += 1) {
    if (bytes[index] !== 0) continue;
    if (index === start) invalid();
    try {
      changedPaths.push(decoder.decode(bytes.subarray(start, index)));
    } catch {
      invalid();
    }
    start = index + 1;
  }
  if (start !== bytes.length) invalid();
  return changedPaths;
}

export function validateAgentEvalSeed(seed, gateNames) {
  try {
    assert.ok(isPlainObject(seed));
    assert.deepEqual(Object.keys(seed).sort(), [
      'cases',
      'grading_model',
      'schema_version',
      'status',
    ]);
    assert.equal(seed.schema_version, 1);
    const snapshot = seed.status === 'snapshot';
    if (!snapshot) assert.equal(seed.status, 'initial_seed');
    assert.equal(
      seed.grading_model,
      'Final repository and runtime outcomes, independent of command sequence',
    );
    assert.ok(Array.isArray(gateNames));
    assert.equal(new Set(gateNames).size, gateNames.length);
    assert.ok(Array.isArray(seed.cases));
    assert.equal(seed.cases.length, expectedEvalCaseContracts.length);
    const ids = new Set();
    const commits = new Set();
    for (const [index, testCase] of seed.cases.entries()) {
      const expected = expectedEvalCaseContracts[index];
      assert.ok(isPlainObject(testCase));
      assert.deepEqual(Object.keys(testCase).sort(), [
        ...(snapshot ? [] : ['commit']),
        'family',
        'graders',
        'id',
        'outcome',
        ...(snapshot ? [] : ['parent']),
        'synthetic_fixture',
      ]);
      assert.match(testCase.id, /^[a-z0-9][a-z0-9-]{0,63}$/);
      assert.equal(ids.has(testCase.id), false);
      ids.add(testCase.id);
      assert.equal(testCase.id, expected.id);
      assert.equal(testCase.family, expected.family);
      assert.equal(testCase.synthetic_fixture, true);
      if (!snapshot) {
        assert.match(testCase.commit, /^[0-9a-f]{40}$/);
        assert.match(testCase.parent, /^[0-9a-f]{40}$/);
        assert.notEqual(testCase.commit, testCase.parent);
        assert.equal(commits.has(testCase.commit), false);
        commits.add(testCase.commit);
        if (index > 0) assert.equal(testCase.parent, seed.cases[index - 1].commit);
      }
      assert.equal(typeof testCase.outcome, 'string');
      assert.equal(testCase.outcome, testCase.outcome.trim());
      assert.ok(
        [...testCase.outcome].every((character) => {
          const codePoint = character.codePointAt(0);
          return codePoint !== undefined && codePoint > 31 && codePoint !== 127;
        }),
      );
      assert.deepEqual(testCase.graders, expected.graders);
      assert.equal(new Set(testCase.graders).size, testCase.graders.length);
      for (const grader of testCase.graders) assert.ok(gateNames.includes(grader));
    }
    assert.deepEqual(
      seed.cases.map(({ family }) => family),
      expectedEvalFamilies,
    );
  } catch {
    throw new Error('agent-eval seed is invalid');
  }
}

function caseContractHash(testCase) {
  return createHash('sha256').update(JSON.stringify(testCase)).digest('hex');
}

export function validateAgentEvalPolicyAnchor(anchor) {
  assert.deepEqual(anchor, expectedAgentEvalPolicyAnchor, 'agent-eval policy anchor is invalid');
}

export function readAgentEvalPolicyAnchor(file = agentEvalPolicyAnchorPath) {
  try {
    const anchor = readJson(file);
    validateAgentEvalPolicyAnchor(anchor);
    return anchor;
  } catch {
    throw new Error('agent-eval policy anchor is invalid');
  }
}

export function generateAgentEvalPolicyEpoch3Trials(inventory, evaluate = agentEvalPolicyDecision) {
  return {
    schema_version: 1,
    policy_epochs: [2, 3],
    repetitions_per_case: 3,
    cases: expectedAgentEvalPolicyEpoch3TrialCases.map((testCase) => ({
      id: testCase.id,
      changed_paths: testCase.changed_paths,
      repetitions: [1, 2, 3].map((repetition) => ({
        repetition,
        decisions: [
          evaluate(2, testCase.changed_paths, inventory),
          evaluate(3, testCase.changed_paths, inventory),
        ],
      })),
    })),
  };
}

async function serializeAgentEvalPolicyEpoch3Trials(report) {
  return formatText(JSON.stringify(report), { parser: 'json', printWidth: 100 });
}

const canonicalAgentEvalPolicyEpoch3TrialsText = await serializeAgentEvalPolicyEpoch3Trials(
  generateAgentEvalPolicyEpoch3Trials(expectedAgentEvalPolicyEpoch3HarnessInventory),
);

export function validateAgentEvalPolicyEpoch3Trials(report, inventory) {
  try {
    assert.deepEqual(report, generateAgentEvalPolicyEpoch3Trials(inventory));
  } catch {
    throw new Error('agent-eval policy epoch 3 trials are invalid');
  }
}

export function validateAgentEvalPolicyEpoch3(policy, trialsText, gateNames, inventory) {
  try {
    assert.deepEqual(inventory, expectedAgentEvalPolicyEpoch3HarnessInventory);
    assert.equal(typeof trialsText, 'string');
    assert.equal(trialsText, canonicalAgentEvalPolicyEpoch3TrialsText);
    const trials = JSON.parse(trialsText);
    validateAgentEvalPolicyEpoch3Trials(trials, inventory);
    assert.ok(Array.isArray(gateNames));
    for (const requiredGate of expectedAgentEvalPolicyEpoch3RequiredGates) {
      assert.ok(gateNames.includes(requiredGate));
    }
    assert.deepEqual(policy, {
      schema_version: 1,
      policy_epoch: 3,
      predecessor_policy_epoch: 2,
      predecessor_path: agentEvalPolicyAnchorPath,
      authorized_task: 'classify-compose-input',
      reason:
        'Reclassify exact compose.yaml as feature-maintained deployment evidence under mandatory architecture, compose, supply-chain, and reproducible gates.',
      feature_maintained_path: 'compose.yaml',
      required_gates: expectedAgentEvalPolicyEpoch3RequiredGates,
      trial_report_path: agentEvalPolicyEpoch3TrialsPath,
      trial_report_sha256: createHash('sha256').update(trialsText).digest('hex'),
    });
  } catch {
    throw new Error('agent-eval policy epoch 3 is invalid');
  }
}

export function readAgentEvalPolicyEpoch3(
  policyFile = agentEvalPolicyEpoch3Path,
  trialsFile = agentEvalPolicyEpoch3TrialsPath,
  gateNames = readJson('docs/engineering/verification-gates.json').gates.map(({ name }) => name),
  inventory = readJson(agentEvalHarnessInventoryPath),
) {
  try {
    const policy = JSON.parse(readFileSync(path.resolve(repoRoot, policyFile), 'utf8'));
    const trialsText = readFileSync(path.resolve(repoRoot, trialsFile), 'utf8');
    validateAgentEvalPolicyEpoch3(policy, trialsText, gateNames, inventory);
    return policy;
  } catch {
    throw new Error('agent-eval policy epoch 3 is invalid');
  }
}

function validateHarnessInventory(inventory) {
  assert.equal(inventory?.schema_version, 1);
  for (const field of ['basenames', 'exact_paths', 'file_prefixes', 'path_prefixes']) {
    assert.ok(Array.isArray(inventory[field]));
    assert.equal(new Set(inventory[field]).size, inventory[field].length);
    for (const entry of inventory[field]) {
      assert.equal(typeof entry, 'string');
      assert.ok(entry.length > 0 && !entry.startsWith('/') && !entry.includes('..'));
    }
  }
  for (const basename of inventory.basenames) assert.ok(!basename.includes('/'));
  for (const prefix of inventory.file_prefixes) assert.ok(!prefix.endsWith('/'));
  for (const prefix of inventory.path_prefixes) assert.ok(prefix.endsWith('/'));
  if (requiredHarnessExactPaths.some((required) => !inventory.exact_paths.includes(required))) {
    throw new Error('agent-eval harness inventory is incomplete');
  }
}

export function instructionHarnessChanges(changedPaths, inventory, policyEpoch = 3) {
  validateHarnessInventory(inventory);
  assert.ok(Array.isArray(changedPaths));
  assert.ok([2, 3].includes(policyEpoch));
  return changedPaths.filter((changedPath) => {
    assert.equal(typeof changedPath, 'string');
    const basename = path.posix.basename(changedPath);
    const featureMaintained =
      policyEpoch === 3 && featureMaintainedDeploymentPaths.has(changedPath);
    const predecessorProtected =
      policyEpoch === 2 && featureMaintainedDeploymentPaths.has(changedPath);
    return (
      !featureMaintainedHarnessTestPaths.has(changedPath) &&
      !featureMaintained &&
      (predecessorProtected ||
        inventory.basenames.includes(basename) ||
        inventory.exact_paths.includes(changedPath) ||
        inventory.file_prefixes.some((prefix) => changedPath.startsWith(prefix)) ||
        inventory.path_prefixes.some((prefix) => changedPath.startsWith(prefix)))
    );
  });
}

export function agentEvalPolicyDecision(policyEpoch, changedPaths, inventory) {
  const protectedPaths = instructionHarnessChanges(changedPaths, inventory, policyEpoch);
  return {
    policy_epoch: policyEpoch,
    disposition: protectedPaths.length === 0 ? 'feature-maintained' : 'protected',
    protected_paths: protectedPaths,
  };
}

export function generateAgentEvalReport(
  seed,
  gitEvidence = parseEvalGitEvidence(process.env.VALTALLY_EVAL_GIT_EVIDENCE ?? ''),
  gateNames = readJson('docs/engineering/verification-gates.json').gates.map(({ name }) => name),
) {
  validateAgentEvalSeed(seed, gateNames);
  if (gitEvidence.size !== seed.cases.length) {
    throw new Error('agent-eval Git evidence is incomplete');
  }
  return {
    schema_version: 1,
    status: 'initial_seed_baseline',
    methodology:
      'One historical M0 candidate per existing family; final state is qualified only with the full repository entry-point report.',
    cases: seed.cases.map((testCase) => {
      const evidence = gitEvidence.get(testCase.id);
      if (!evidence) throw new Error('agent-eval Git evidence is incomplete');
      if (Object.values(evidence).some((value) => value === undefined || Number.isNaN(value))) {
        throw new Error('agent-eval Git evidence is invalid');
      }
      return {
        id: testCase.id,
        family: testCase.family,
        ...(seed.status === 'snapshot' ? {} : { commit: testCase.commit, parent: testCase.parent }),
        outcome: testCase.outcome,
        case_contract_sha256: caseContractHash(testCase),
        trial_count: 1,
        ...evidence,
        boundary_graders: testCase.graders,
        trial_disposition: {
          task: 'historical_focused_candidate_present',
          regressions: 'not_replayed_in_initial_baseline',
        },
        efficiency: {
          retries: null,
          latency_ms: null,
          model_input_units: null,
          cost: null,
          review_rework: null,
          status: 'not_recorded_in_repository',
        },
      };
    }),
    growth_baseline: 'docs/engineering/delivery-baseline.json',
    repeated_trials: {
      status: 'not_yet_available',
      instruction_change_qualified: false,
    },
  };
}

export function validateAgentEval(seed, report, gateNames, qualification = {}) {
  validateAgentEvalSeed(seed, gateNames);
  assert.equal(report.schema_version, 1);
  assert.equal(report.status, 'initial_seed_baseline');
  assert.deepEqual(
    report.cases.map(({ id }) => id),
    seed.cases.map(({ id }) => id),
  );
  for (const [index, testCase] of seed.cases.entries()) {
    const reported = report.cases[index];
    if (
      reported.family !== testCase.family ||
      Object.hasOwn(reported, 'source_task') ||
      reported.commit !== testCase.commit ||
      reported.parent !== testCase.parent ||
      reported.outcome !== testCase.outcome ||
      reported.case_contract_sha256 !== caseContractHash(testCase) ||
      reported.trial_count !== 1 ||
      reported.focused_commit !== true ||
      reported.cumulative_candidate_present !== true ||
      !sameJson(reported.trial_disposition, {
        task: 'historical_focused_candidate_present',
        regressions: 'not_replayed_in_initial_baseline',
      }) ||
      !sameJson(reported.boundary_graders, testCase.graders)
    ) {
      throw new Error('agent-eval report disagrees with its seed');
    }
  }
  assert.equal(report.repeated_trials.status, 'not_yet_available');
  assert.equal(report.repeated_trials.instruction_change_qualified, false);

  const {
    changedPaths = [],
    harnessInventory,
    parentBaselinePresent = false,
    policyBootstrap = false,
    policyTransition = false,
  } = qualification;
  assert.equal(typeof parentBaselinePresent, 'boolean');
  assert.equal(typeof policyBootstrap, 'boolean');
  assert.equal(typeof policyTransition, 'boolean');
  if (policyBootstrap && policyTransition) {
    throw new Error('agent-eval policy transition evidence is invalid');
  }
  const expectedProtectedChanges = policyBootstrap
    ? expectedAgentEvalPolicyBootstrapChanges
    : policyTransition
      ? expectedAgentEvalPolicyEpoch3TransitionProtectedChanges
      : [];
  if (
    parentBaselinePresent &&
    ((policyTransition && !changedPaths.includes('compose.yaml')) ||
      !sameJson(
        instructionHarnessChanges(changedPaths, harnessInventory),
        expectedProtectedChanges,
      ))
  ) {
    throw new Error('instruction or eval-harness change lacks repeated-trial improvement evidence');
  }
}

function readJson(file) {
  return JSON.parse(readFileSync(path.resolve(repoRoot, file), 'utf8'));
}

function readScannerJson(file) {
  try {
    return JSON.parse(readFileSync(path.resolve(repoRoot, file), 'utf8'));
  } catch {
    throw new Error('scanner report could not be read');
  }
}

function writeJson(file, value) {
  writeFileSync(path.resolve(repoRoot, file), `${JSON.stringify(value, null, 2)}\n`);
}

async function writeAgentEvalPolicyEpoch3Trials(file) {
  const inventory = readJson(agentEvalHarnessInventoryPath);
  const report = generateAgentEvalPolicyEpoch3Trials(inventory);
  const formatted = await serializeAgentEvalPolicyEpoch3Trials(report);
  writeFileSync(path.resolve(repoRoot, file), formatted);
}

function sameJson(left, right) {
  return JSON.stringify(left) === JSON.stringify(right);
}

function checkMetrics(baselinePath, exceptionsPath) {
  const exceptions = validateMetricExceptionRegister(readJson(exceptionsPath));
  const current = measureRepository();
  const baseline = readJson(baselinePath);
  assertMetricsBaseline(baseline, current);
  const previousText = process.env.VALTALLY_PREVIOUS_BASELINE ?? '';
  if (previousText !== '') {
    const previous = JSON.parse(previousText);
    const regressions = compareMetrics(previous.metrics, current);
    assertMetricRegressions(regressions, exceptions);
  }
  process.stdout.write(`${JSON.stringify(baseline)}\n`);
}

function writeMetrics(baselinePath) {
  writeJson(baselinePath, metricsBaseline(measureRepository()));
}

function checkAgentEval(seedPath, reportPath, inventoryPath) {
  readAgentEvalPolicyAnchor();
  const seed = readJson(seedPath);
  const report = readJson(reportPath);
  const harnessInventory = readJson(inventoryPath);
  const gateNames = readJson('docs/engineering/verification-gates.json').gates.map(
    ({ name }) => name,
  );
  readAgentEvalPolicyEpoch3(
    agentEvalPolicyEpoch3Path,
    agentEvalPolicyEpoch3TrialsPath,
    gateNames,
    harnessInventory,
  );
  const parentBaseline = process.env.VALTALLY_EVAL_PARENT_BASELINE_PRESENT;
  assert.ok(['0', '1'].includes(parentBaseline), 'agent-eval parent-baseline evidence is invalid');
  const policyBootstrap = process.env.VALTALLY_EVAL_POLICY_BOOTSTRAP;
  assert.ok(
    ['0', '1'].includes(policyBootstrap),
    'agent-eval policy-bootstrap evidence is invalid',
  );
  const policyTransition = process.env.VALTALLY_EVAL_POLICY_TRANSITION;
  assert.ok(
    ['0', '1'].includes(policyTransition),
    'agent-eval policy-transition evidence is invalid',
  );
  const changedPaths = parseChangedPathsEnvelope(
    process.env.VALTALLY_EVAL_CHANGED_PATHS_ENCODED ?? '',
  );
  validateAgentEval(seed, report, gateNames, {
    changedPaths,
    harnessInventory,
    parentBaselinePresent: parentBaseline === '1',
    policyBootstrap: policyBootstrap === '1',
    policyTransition: policyTransition === '1',
  });
  if (!sameJson(report, generateAgentEvalReport(seed, undefined, gateNames))) {
    throw new Error('agent-eval report does not reproduce its seed and Git evidence');
  }
  process.stdout.write(`${JSON.stringify(report)}\n`);
}

function usage() {
  return 'usage: verify-delivery-quality.js scan|clean-tree|metrics|agent-eval ...';
}

async function main() {
  const [command, action, first, second, third] = process.argv.slice(2);
  if (command === 'scan') {
    const secretPolicy = second ? readJson(second) : emptySecretExceptionPolicy;
    const summary = summarizeTrivyReport(readScannerJson(first), action, secretPolicy, third);
    if (action === 'secret-canary') {
      assertSecretScannerCanary(summary);
      return;
    }
    process.stdout.write(`${JSON.stringify(summary)}\n`);
    assertScanPolicy(summary);
    return;
  }
  if (command === 'clean-tree') {
    assertCleanTree(process.env.VALTALLY_GIT_STATUS ?? '');
    return;
  }
  if (command === 'metrics' && action === 'write') {
    writeMetrics(first ?? 'docs/engineering/delivery-baseline.json');
    return;
  }
  if (command === 'metrics' && action === 'check') {
    checkMetrics(
      first ?? 'docs/engineering/delivery-baseline.json',
      second ?? 'docs/engineering/delivery-exceptions.json',
    );
    return;
  }
  if (command === 'agent-eval' && action === 'policy-epoch-3-trials-write') {
    await writeAgentEvalPolicyEpoch3Trials(first ?? agentEvalPolicyEpoch3TrialsPath);
    return;
  }
  if (command === 'agent-eval' && action === 'write') {
    const seed = readJson(first ?? 'evals/agent/seed.json');
    const gateNames = readJson('docs/engineering/verification-gates.json').gates.map(
      ({ name }) => name,
    );
    validateAgentEvalSeed(seed, gateNames);
    const report = generateAgentEvalReport(seed, undefined, gateNames);
    writeJson(second ?? 'evals/agent/baseline-report.json', report);
    return;
  }
  if (command === 'agent-eval' && action === 'manifest') {
    const seed = readJson(first ?? 'evals/agent/seed.json');
    const gateNames = readJson('docs/engineering/verification-gates.json').gates.map(
      ({ name }) => name,
    );
    validateAgentEvalSeed(seed, gateNames);
    if (seed.status === 'snapshot') {
      throw new Error('agent-eval Git evidence requires a checkout with the original history');
    }
    for (const testCase of seed.cases) {
      process.stdout.write(`${testCase.id}\t${testCase.parent}\t${testCase.commit}\n`);
    }
    return;
  }
  if (command === 'agent-eval' && action === 'check') {
    checkAgentEval(
      first ?? 'evals/agent/seed.json',
      second ?? 'evals/agent/baseline-report.json',
      third ?? agentEvalHarnessInventoryPath,
    );
    return;
  }
  throw new Error(usage());
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    const message = error instanceof Error ? error.message : 'unknown failure';
    process.stderr.write(`delivery-quality: ${message}\n`);
    process.exitCode = 1;
  });
}
