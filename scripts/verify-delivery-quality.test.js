import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { createHash, randomBytes } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL, URL } from 'node:url';
import test from 'node:test';

const repoRoot = new URL('../', import.meta.url);
const qualityModule = new URL('verify-delivery-quality.js', import.meta.url);
const expectedChecks = [
  'smoke',
  'github-ci',
  'format',
  'lint',
  'typecheck',
  'unit',
  'contract',
  'i18n',
  'architecture',
  'integration',
  'browser',
  'compose',
  'supply-chain',
  'metrics',
  'agent-eval',
  'reproducible',
  'clean-tree',
];
const expectedPolicyEpoch3RequiredGates = [
  'architecture',
  'compose',
  'supply-chain',
  'reproducible',
];
const expectedPolicyEpoch3TransitionProtectedChanges = [
  'docs/engineering/delivery-quality.md',
  'evals/agent/harness-paths.json',
  'evals/agent/policy-epoch-3-trials.json',
  'evals/agent/policy-epoch-3.json',
  'scripts/verify-delivery-quality.js',
  'scripts/verify.sh',
];

function read(relativePath) {
  return readFileSync(new URL(relativePath, repoRoot), 'utf8');
}

function readJson(relativePath) {
  assert.ok(existsSync(new URL(relativePath, repoRoot)), `${relativePath} is missing`);
  return JSON.parse(read(relativePath));
}

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

async function loadQualityModule() {
  assert.ok(existsSync(qualityModule), 'the delivery-quality grader is missing');
  return import(`${pathToFileURL(qualityModule.pathname).href}?test=${Date.now()}`);
}

function filesystemScanReport(results = []) {
  return {
    SchemaVersion: 2,
    ArtifactName: '/snapshot',
    ArtifactType: 'filesystem',
    Results: [
      {
        Target: 'pnpm-lock.yaml',
        Class: 'lang-pkgs',
        Type: 'pnpm',
        Vulnerabilities: [],
      },
      ...results,
    ],
  };
}

function containerScanReport(results = []) {
  return {
    SchemaVersion: 2,
    ArtifactName: '/scan/release-image.tar',
    ArtifactType: 'container_image',
    Results: [
      {
        Target: 'release-image (debian 12)',
        Class: 'os-pkgs',
        Type: 'debian',
        Vulnerabilities: [],
      },
      {
        Target: 'Node.js',
        Class: 'lang-pkgs',
        Type: 'node-pkg',
        Vulnerabilities: [],
      },
      ...results,
    ],
  };
}

test('task verification defaults to smoke and full verification is explicit', () => {
  const selected = spawnSync('bash', ['scripts/verify.sh', '--list'], {
    cwd: repoRoot,
    encoding: 'utf8',
  });
  assert.equal(selected.status, 0, selected.stderr);
  assert.equal(selected.stdout.trim(), 'smoke');
  const full = spawnSync('bash', ['scripts/verify.sh', '--list', '--full'], {
    cwd: repoRoot,
    encoding: 'utf8',
  });
  assert.equal(full.status, 0, full.stderr);
  assert.deepEqual(
    full.stdout.trim().split('\n'),
    expectedChecks.filter(
      (name) => !['smoke', 'github-ci', 'metrics', 'agent-eval'].includes(name),
    ),
  );
  const inventory = readJson('docs/engineering/verification-gates.json');
  assert.deepEqual(inventory.optional_checks, ['metrics', 'agent-eval']);
  assert.deepEqual(inventory.default_checks, ['smoke']);
  assert.equal(inventory.smoke_timeout_seconds, 120);
  assert.equal(inventory.github_ci_timeout_seconds, 30);
});

test('the single entry point exposes the complete ordered gate inventory', () => {
  const verifier = read('scripts/verify.sh');
  const declaration = verifier.match(/^CHECKS=\(([^)]*)\)$/m);

  assert.ok(declaration, 'scripts/verify.sh has no readable CHECKS declaration');
  assert.deepEqual(declaration[1].trim().split(/\s+/), expectedChecks);
  assert.match(verifier, /check_name="check_\$\{name\/\/-\/_\}"/);
});

test('the versioned gate inventory agrees with the executable entry point', () => {
  const inventory = readJson('docs/engineering/verification-gates.json');

  assert.equal(inventory.schema_version, 1);
  assert.equal(inventory.entry_point, 'scripts/verify.sh');
  assert.deepEqual(
    inventory.gates.map(({ name }) => name),
    expectedChecks,
  );
  for (const gate of inventory.gates) {
    assert.ok(gate.evidence.length > 0, `${gate.name} has no named evidence`);
    assert.equal(typeof gate.real_boundary, 'boolean');
  }
});

test('automatic CI runs the explicit github-ci profile and the full workflow is manual only', () => {
  const workflow = read('.github/workflows/verify.yml');
  assert.equal(workflow.match(/scripts\/verify\.sh/g)?.length, 1);
  assert.match(workflow, /permissions:\s*\n\s+contents: read/);
  assert.match(workflow, /persist-credentials: false/);
  assert.match(workflow, /run: scripts\/verify\.sh github-ci/);
  assert.doesNotMatch(workflow, /run: scripts\/verify\.sh smoke/);
  const config = read('vitest.config.ts');
  const profile = config.match(/name: 'github-ci',([\s\S]*?)environment: 'node'/)?.[1];
  assert.ok(profile, 'the GitHub CI test profile is missing');
  assert.doesNotMatch(profile, /\/test\/smoke\/|import-runner|service-catalog/);
  assert.match(profile, /opening-command\.test\.ts/);
  assert.match(profile, /personal-access-token\.test\.ts/);
  assert.match(profile, /money\.test\.ts/);
  assert.doesNotMatch(workflow, /--full|--since/);
  const full = read('.github/workflows/verify-full.yml');
  assert.match(full, /workflow_dispatch:/);
  assert.doesNotMatch(full, /\b(?:push|pull_request|schedule):/);
  assert.match(full, /run: scripts\/verify\.sh --full/);
});

test('toolchain containers receive no repository Git object or configuration mount', () => {
  const verifier = read('scripts/verify.sh');

  assert.doesNotMatch(verifier, /GIT_COMMON_DIR|git-common-dir/);
  assert.equal(verifier.match(/--volume "\$GIT_MASK_SOURCE:\/workspace\/\.git:ro"/g)?.length, 2);
  assert.match(verifier, /verify_git_metadata_mask_fixture/);
});

test('verification publishes only on an automatically assigned loopback port', () => {
  const verifier = read('scripts/verify.sh');

  assert.match(verifier, /VALTALLY_HTTP_PUBLISH=127\.0\.0\.1:0(?:\s|$)/);
  assert.doesNotMatch(verifier, /VALTALLY_HTTP_PUBLISH=127\.0\.0\.1:18080/);
});

test('only explicit fresh-start checks let Compose rebuild the claimed application tag', () => {
  const verifier = read('scripts/verify.sh');
  const ordinaryUpLines = verifier.split('\n').filter((line) => /\be2e\b.*\bup\b/.test(line));

  assert.ok(ordinaryUpLines.length > 0, 'no ordinary Compose startup was found');
  for (const line of ordinaryUpLines) {
    assert.match(
      line,
      /--no-build/,
      `ordinary Compose startup can rebuild the claimed tag: ${line}`,
    );
  }
  assert.equal(verifier.match(/\be2e_building_up\b/g)?.length, 3);
});

test('one-off Compose commands reuse the claimed application image', () => {
  const verifier = read('scripts/verify.sh');
  const oneOffRunLines = verifier.split('\n').filter((line) => /\be2e\s+run\b/.test(line));

  assert.equal(oneOffRunLines.length, 4);
  for (const line of oneOffRunLines) {
    assert.match(
      line,
      /--pull never/,
      `one-off Compose command can rebuild the claimed tag: ${line}`,
    );
  }
});

test('the release image permits hosted imports but rejects standalone agent artifacts', () => {
  const verifier = read('scripts/verify.sh');
  const probe = /run_owned_container local-parser-artifact[\s\S]*?-e '([\s\S]*?)' \|\| fail/.exec(
    verifier,
  )?.[1];
  assert.ok(probe, 'the built release image has no agent artifact probe');
  const directory = mkdtempSync(path.join(tmpdir(), 'valtally-release-agent-artifacts-'));
  const assetRoot = path.join(directory, 'workspace/apps/agent');
  const assets = [
    'src/valtally/scripts/problem-details.ts',
    'src/valtally/scripts/import-runner.ts',
    'src/valtally/scripts/import-bridge.js',
    'src/valtally/scripts/import-data.ts',
    'src/valtally/scripts/easyfinance.ts',
    'src/valtally/scripts/easyfinance-limits.ts',
    'src/valtally/scripts/migration.ts',
    '.agent/valtally/references/import-runner.md',
  ];
  const inspect = () =>
    spawnSync(
      process.execPath,
      [
        '-e',
        probe
          .replaceAll('/workspace', `${directory}/workspace`)
          .replaceAll('/opt/valtally', `${directory}/opt/valtally`),
      ],
      { encoding: 'utf8' },
    ).status;
  try {
    for (const asset of assets) {
      const file = path.join(assetRoot, asset);
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(file, 'synthetic hosted import asset\n');
    }
    assert.equal(inspect(), 0, 'the hosted import dependency closure was rejected');
    const dependency = path.join(assetRoot, 'src/valtally/scripts/import-data.ts');
    rmSync(dependency);
    assert.equal(inspect(), 42, 'a missing hosted parser dependency was accepted');
    writeFileSync(dependency, 'synthetic hosted import asset\n');
    const helper = path.join(assetRoot, 'src/valtally/scripts/helper.ts');
    writeFileSync(helper, 'synthetic standalone agent helper\n');
    assert.equal(inspect(), 42, 'the standalone helper was accepted');
    rmSync(helper);
    const serverSource = path.join(directory, 'workspace/apps/server/src');
    mkdirSync(serverSource, { recursive: true });
    assert.equal(inspect(), 42, 'server source entered the release image');
    rmSync(serverSource, { recursive: true });
    const unexpectedDirectory = path.join(assetRoot, 'unexpected');
    mkdirSync(unexpectedDirectory);
    assert.equal(inspect(), 42, 'an unexpected agent directory was accepted');
    rmSync(unexpectedDirectory, { recursive: true });
    rmSync(dependency);
    symlinkSync(path.join(assetRoot, assets[0]), dependency);
    assert.equal(inspect(), 42, 'an allowlisted filename could hide a symlink');
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('the release image removes build-only package managers', () => {
  const releaseStage = read('docker/Dockerfile').split('FROM base AS release')[1];
  const verifier = read('scripts/verify.sh');

  assert.ok(releaseStage, 'docker/Dockerfile has no release stage');
  for (const buildOnlyPath of [
    '/usr/local/lib/node_modules/npm',
    '/usr/local/lib/node_modules/corepack',
    '/usr/local/bin/npm',
    '/usr/local/bin/npx',
    '/usr/local/bin/corepack',
    '/usr/local/bin/yarn',
    '/usr/local/bin/yarnpkg',
  ]) {
    assert.match(
      releaseStage,
      new RegExp(`rm (?:-\\w+ )*[^\\n]*${buildOnlyPath.replaceAll('/', '\\/')}`),
      `${buildOnlyPath} is not removed from the release stage`,
    );
    assert.match(
      verifier,
      new RegExp(buildOnlyPath.replaceAll('/', '\\/')),
      `${buildOnlyPath} is not checked in the built release artifact`,
    );
  }
  assert.match(releaseStage, /rm (?:-\w+ )*[^\n]*\/opt\/yarn-\*/);
  assert.match(verifier, /\/opt\/yarn-v1\.22\.22/);
  assert.match(verifier, /assert_owned_image "\$image_tag"/);
  assert.match(verifier, /VERIFY_CLAIMED_IMAGE_IDS\["\$image_tag"\]/);
  assert.match(verifier, /run_owned_container release-artifact/);
  assert.match(verifier, /--network none/);
  assert.match(verifier, /--read-only/);
  assert.match(verifier, /--entrypoint node/);
  assert.match(verifier, /type=bind[^\n]*dst=\/usr\/local\/bin\/npm[^\n]*readonly/);
  assert.match(verifier, /type=bind[^\n]*dst=\/usr\/local\/bin\/yarn[^\n]*readonly/);
  assert.equal(verifier.match(/release_probe_status == 42/g)?.length, 2);
  assert.match(verifier, /verify_release_image_runtime "\$VERIFY_SCAN_IMAGE"/);
});

test('the scanner pin participates in the dependency-decision gate', () => {
  const verifier = `${read('scripts/verify.sh')}\n${read('scripts/verify-harness-lib.sh')}`;
  const supplyChain = read('scripts/verify.sh')
    .split('check_supply_chain() {')[1]
    .split('\n}\n\ncheck_metrics()')[0];

  assert.match(verifier, /for shipped in [^\n]*aquasec\/trivy/);
  assert.match(verifier, /--config \/scan\/empty-config\.yaml/);
  assert.match(verifier, /--ignorefile \/scan\/empty\.ignore/);
  assert.match(verifier, /--scanners vuln,secret/);
  assert.match(verifier, /verify_private_secret_scanner_canary/);
  assert.match(verifier, /git[^\n]*ls-tree/);
  assert.match(verifier, /git[^\n]*cat-file blob/);
  assert.doesNotMatch(verifier, /git[^\n]*archive/);
  assert.match(verifier, /--network none/);
  assert.doesNotMatch(verifier, /--volume "\$REPO_ROOT:\/workspace:ro"/);
  assert.match(verifier, /VERIFY_SCAN_IMAGE/);
  assert.doesNotMatch(verifier, /--severity/);
  assert.match(supplyChain, /-t "\$VERIFY_SCAN_IMAGE"/);
  assert.doesNotMatch(supplyChain, /\bAPP_IMAGE\b/);
});

test('only the image secret scan fingerprints the reviewed generated-locale false positives', () => {
  const verifier = read('scripts/verify.sh');
  const dockerfile = read('docker/Dockerfile');
  const exceptionPath = new URL('scripts/trivy-image-secret-exceptions.json', repoRoot);

  assert.ok(existsSync(exceptionPath), 'the image secret exception policy is missing');
  const policy = readJson('scripts/trivy-image-secret-exceptions.json');
  assert.deepEqual(
    policy.exceptions.map(({ rule_id }) => rule_id),
    ['sendgrid-api-token', 'sendgrid-api-token'],
  );
  assert.equal(new Set(policy.exceptions.map(({ match_sha256 }) => match_sha256)).size, 2);
  for (const exception of policy.exceptions) {
    assert.equal(exception.target_glob, '/workspace/apps/web/dist/assets/credential-form-*.js');
    assert.equal(exception.start_line, 24);
    assert.match(exception.match_sha256, /^[0-9a-f]{64}$/);
    assert.ok(exception.reason.length > 0);
    assert.ok(exception.removal_condition.length > 0);
  }
  assert.equal(verifier.match(/scripts\/trivy-image-secret-exceptions\.json/g)?.length, 1);
  assert.doesNotMatch(verifier, /--secret-config/);
  function assertPublicBuildInputs(source) {
    const instructions = source.replaceAll(/\\\r?\n/gu, '');
    const args = [];
    let stage = '';
    for (const line of instructions.split('\n')) {
      if (/^\s*FROM\b/iu.test(line)) stage = /\sAS\s+(\S+)\s*$/iu.exec(line)?.[1] ?? '';
      if (/^\s*ARG\b/iu.test(line)) args.push(`${stage}|${line.trim().replaceAll(/\s+/gu, ' ')}`);
    }
    assert.deepEqual(args, ['build|ARG VALTALLY_APP_COMMIT', 'release|ARG VALTALLY_APP_COMMIT']);
    assert.doesNotMatch(instructions, /--mount=[^\s]*\btype=secret(?:,|\s|$)/u);
  }
  assertPublicBuildInputs(dockerfile);
  for (const changed of [
    `${dockerfile}\nARG SYNTHETIC_SECRET\n`,
    dockerfile.replace('ARG VALTALLY_APP_COMMIT', 'ARG VALTALLY_APP_COMMIT=synthetic-secret'),
    dockerfile.replace('ARG VALTALLY_APP_COMMIT', 'ARG VALTALLY_APP_COMMIT\nARG SYNTHETIC_SECRET'),
    dockerfile.replace('FROM dependencies AS build', 'FROM dependencies AS unapproved'),
    `${dockerfile}\nRUN --mount=type=secret,id=canary true\n`,
    `${dockerfile}\nRUN --mount=id=canary,type=secret true\n`,
    `${dockerfile}\nRUN --mount=type=\\\nsecret,id=canary true\n`,
    `${dockerfile}\n  arg SYNTHETIC_SECRET\n`,
  ])
    assert.throws(() => assertPublicBuildInputs(changed));
});

test('clean-tree policy rejects any porcelain status without echoing it', async () => {
  const { assertCleanTree } = await loadQualityModule();

  assert.doesNotThrow(() => assertCleanTree(''));
  assert.throws(() => assertCleanTree(' M synthetic-private-name\n'), /working tree is not clean/);
});

test('scan policy rejects a failing container result without returning secret matches', async () => {
  const { assertScanPolicy, summarizeTrivyReport } = await loadQualityModule();
  const marker = 'synthetic-marker-must-not-escape';
  const report = containerScanReport([
    {
      Target: 'release-image',
      Class: 'os-pkgs',
      Type: 'debian',
      Vulnerabilities: [
        {
          VulnerabilityID: 'CVE-SYNTHETIC',
          Severity: 'CRITICAL',
          PkgName: 'synthetic-package',
          InstalledVersion: '1.0.0',
          FixedVersion: '1.0.1',
        },
      ],
    },
    {
      Target: 'release-image',
      Class: 'secret',
      Type: 'secret',
      Secrets: [
        {
          RuleID: 'synthetic-secret',
          Category: 'Synthetic',
          Severity: 'MEDIUM',
          StartLine: 1,
          Match: marker,
        },
      ],
    },
  ]);

  const summary = summarizeTrivyReport(report, 'container');
  assert.equal(summary.vulnerabilities.critical, 1);
  assert.equal(summary.secrets.total, 1);
  assert.deepEqual(summary.secrets.findings, [
    {
      rule_id: 'synthetic-secret',
      category: 'Synthetic',
      severity: 'MEDIUM',
      target: 'release-image',
      start_line: 1,
    },
  ]);
  assert.deepEqual(summary.findings, [
    {
      id: 'CVE-SYNTHETIC',
      package: 'synthetic-package',
      installed_version: '1.0.0',
      fixed_version: '1.0.1',
      severity: 'CRITICAL',
    },
  ]);
  assert.ok(!JSON.stringify(summary).includes(marker));
  assert.throws(() => assertScanPolicy(summary), /container scan policy failed/);
});

test('secret exceptions are fingerprint-exact and fail when stale', async () => {
  const { summarizeTrivyReport } = await loadQualityModule();
  const match = 'synthetic-detector-shaped-output';
  const report = containerScanReport([
    {
      Target: '/workspace/apps/web/dist/assets/index-synthetic.js',
      Class: 'secret',
      Type: 'secret',
      Secrets: [
        {
          RuleID: 'synthetic-rule',
          Category: 'Synthetic',
          Severity: 'MEDIUM',
          StartLine: 4,
          Match: match,
        },
      ],
    },
  ]);
  const policy = {
    schema_version: 1,
    exceptions: [
      {
        rule_id: 'synthetic-rule',
        category: 'Synthetic',
        severity: 'MEDIUM',
        target_glob: '/workspace/apps/web/dist/assets/index-*.js',
        start_line: 4,
        match_sha256: '6e750e26d40bb222b80606f3f130ab11df03fe8d054410689c39ede846b87737',
        reason: 'A synthetic fixture exercises exact exception matching.',
        removal_condition: 'Remove with the synthetic fixture.',
      },
    ],
  };

  const summary = summarizeTrivyReport(report, 'container', policy);
  assert.deepEqual(summary.secrets, { total: 0, ignored: 1, findings: [] });
  assert.ok(!JSON.stringify(summary).includes(match));
  assert.throws(
    () => summarizeTrivyReport(containerScanReport(), 'container', policy),
    /secret exception has no current finding/,
  );
  assert.throws(
    () =>
      summarizeTrivyReport(report, 'container', {
        ...policy,
        exceptions: [{ ...policy.exceptions[0], match_sha256: '0'.repeat(64) }],
      }),
    /secret exception has no current finding/,
  );
});

test('scan policy fails closed when scanner output has no recognized schema', async () => {
  const { summarizeTrivyReport } = await loadQualityModule();

  assert.throws(
    () => summarizeTrivyReport({ Results: [] }, 'container'),
    /scanner report schema is not recognized/,
  );
});

test('scanner reports bind the exact schema, artifact, result shape, and required coverage', async () => {
  const { summarizeTrivyReport } = await loadQualityModule();

  assert.doesNotThrow(() => summarizeTrivyReport(filesystemScanReport(), 'filesystem'));
  assert.doesNotThrow(() => summarizeTrivyReport(containerScanReport(), 'container'));
  assert.throws(
    () => summarizeTrivyReport({ ...filesystemScanReport(), SchemaVersion: 999 }, 'filesystem'),
    /scanner report schema is not recognized/,
  );
  assert.throws(
    () =>
      summarizeTrivyReport({ ...filesystemScanReport(), ArtifactName: '/workspace' }, 'filesystem'),
    /scanner report artifact is not recognized/,
  );
  assert.throws(
    () =>
      summarizeTrivyReport(
        { ...filesystemScanReport(), ArtifactType: 'container_image' },
        'filesystem',
      ),
    /scanner report artifact is not recognized/,
  );
  assert.throws(
    () => summarizeTrivyReport({ ...filesystemScanReport(), Results: [{}] }, 'filesystem'),
    /scanner report result is invalid/,
  );
  assert.throws(
    () => summarizeTrivyReport({ ...filesystemScanReport(), Results: [] }, 'filesystem'),
    /scanner report lacks required coverage/,
  );
  assert.throws(
    () =>
      summarizeTrivyReport(
        {
          ...containerScanReport(),
          Results: containerScanReport().Results.filter(({ Class }) => Class !== 'os-pkgs'),
        },
        'container',
      ),
    /scanner report lacks required coverage/,
  );
  assert.throws(
    () =>
      summarizeTrivyReport(
        {
          ...containerScanReport(),
          Results: containerScanReport().Results.filter(({ Class }) => Class !== 'lang-pkgs'),
        },
        'container',
      ),
    /scanner report lacks required coverage/,
  );
});

test('scanner reports validate every vulnerability and secret field consumed by policy', async () => {
  const { summarizeTrivyReport } = await loadQualityModule();
  const vulnerability = {
    VulnerabilityID: 'CVE-SYNTHETIC',
    Severity: 'HIGH',
    PkgName: 'synthetic-package',
    InstalledVersion: '1',
    FixedVersion: '2',
  };
  const secret = {
    RuleID: 'synthetic-rule',
    Category: 'Synthetic',
    Severity: 'MEDIUM',
    StartLine: 1,
    Match: 'synthetic-match',
  };
  for (const field of Object.keys(vulnerability)) {
    const malformed = { ...vulnerability, [field]: 7 };
    assert.throws(
      () =>
        summarizeTrivyReport(
          containerScanReport([
            {
              Target: 'release-image',
              Class: 'os-pkgs',
              Type: 'debian',
              Vulnerabilities: [malformed],
            },
          ]),
          'container',
        ),
      /scanner vulnerability entry is invalid/,
    );
  }
  for (const field of Object.keys(secret)) {
    const malformed = { ...secret, [field]: field === 'StartLine' ? '1' : 7 };
    assert.throws(
      () =>
        summarizeTrivyReport(
          containerScanReport([
            {
              Target: 'release-image',
              Class: 'secret',
              Type: 'secret',
              Secrets: [malformed],
            },
          ]),
          'container',
        ),
      /scanner secret entry is invalid/,
    );
  }
});

test('secret scanner coverage does not invent a result type Trivy omits', async () => {
  const { assertSecretScannerCanary, summarizeTrivyReport } = await loadQualityModule();
  const report = {
    SchemaVersion: 2,
    ArtifactName: '/canary',
    ArtifactType: 'filesystem',
    Results: [
      {
        Target: '/canary/detector-input.txt',
        Class: 'secret',
        Secrets: [
          {
            RuleID: 'synthetic-rule',
            Category: 'Synthetic',
            Severity: 'MEDIUM',
            StartLine: 1,
            Match: 'synthetic-match',
          },
        ],
      },
    ],
  };

  const summary = summarizeTrivyReport(report, 'secret-canary');
  assert.doesNotThrow(() => assertSecretScannerCanary(summary));
});

test('malformed raw scanner output has one constant private diagnostic', () => {
  const directory = mkdtempSync(path.join(tmpdir(), 'valtally-scanner-report-'));
  const reportPath = path.join(directory, 'raw.json');
  const marker = randomBytes(24).toString('hex');
  try {
    writeFileSync(reportPath, `{"SchemaVersion":2,"private":"${marker}`);
    const result = spawnSync(
      process.execPath,
      [qualityModule.pathname, 'scan', 'filesystem', reportPath],
      {
        encoding: 'utf8',
      },
    );
    assert.notEqual(result.status, 0);
    assert.equal(result.stdout, '');
    assert.equal(result.stderr.includes(marker), false);
    assert.match(result.stderr, /scanner report could not be read/);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('shell scan failures expose only an allowlisted constant parser diagnostic', () => {
  const verifier = read('scripts/verify.sh');

  assert.match(verifier, /safe_parser_diagnostic='scanner report validation failed'/);
  assert.match(verifier, /scanner report lacks required coverage/);
  assert.doesNotMatch(verifier, /printf[^\n]*<"\$parser_stderr"/);
});

test('metric regressions require exact author metadata and external Tasks review', async () => {
  const {
    assertMetricRegressions,
    assertMetricsBaseline,
    compareMetrics,
    instructionHarnessChanges,
  } = await loadQualityModule();
  const harnessInventory = readJson('evals/agent/harness-paths.json');
  const previous = {
    dependencies: { production: 8 },
    bundle: { gzip_bytes: 100 },
    modules: { web: { complexity_max: 3, duplication_ppm: 0, dead_files: 0 } },
  };
  const current = clone(previous);
  current.bundle.gzip_bytes = 101;

  const regressions = compareMetrics(previous, current);
  assert.deepEqual(
    regressions.map(({ metric }) => metric),
    ['bundle.gzip_bytes'],
  );
  assert.throws(
    () => assertMetricRegressions(regressions, []),
    /metric regression has no exact exception/,
  );
  assert.doesNotThrow(() =>
    assertMetricRegressions(regressions, [
      {
        metric: 'bundle.gzip_bytes',
        baseline: 100,
        current: 101,
        reason: 'A measured synthetic fixture exercises the policy.',
        cleanup_plan: 'Remove the fixture before integration.',
        removal_issue: 'synthetic-example',
      },
    ]),
  );
  assert.deepEqual(
    instructionHarnessChanges(['docs/engineering/delivery-exceptions.json'], harnessInventory),
    [],
  );
  assert.throws(
    () =>
      assertMetricRegressions(regressions, [
        {
          metric: 'bundle.gzip_bytes',
          baseline: 100,
          current: 101,
          reason: 'Candidate-authored metadata cannot claim independent review.',
          cleanup_plan: 'Remove the fixture before integration.',
          removal_issue: 'synthetic-example',
          reviewed_by: 'candidate-controlled-string',
        },
      ]),
    /metric exception entry is invalid/,
  );
  assert.throws(
    () =>
      assertMetricRegressions(
        [],
        [
          {
            metric: 'bundle.gzip_bytes',
            baseline: 100,
            current: 101,
            reason: 'A stale exception must not survive its regression.',
            cleanup_plan: 'Delete it immediately.',
            removal_issue: 'synthetic-example',
          },
        ],
      ),
    /metric exception has no current regression/,
  );

  const document = {
    schema_version: 1,
    status: 'initial_baseline',
    algorithm_version: 4,
    metrics: current,
  };
  assert.doesNotThrow(() => assertMetricsBaseline(document, current));
  assert.throws(
    () => assertMetricsBaseline({ ...document, algorithm_version: 3 }, current),
    /delivery baseline does not reproduce current metrics/,
  );
});

test('metric exceptions form one exact increasing chain from anchor to measurement', async () => {
  const { assertMetricRegressions } = await loadQualityModule();
  const regression = (current) => [{ metric: 'bundle.gzip_bytes', baseline: 100, current }];
  const exception = (baseline, current) => ({
    metric: 'bundle.gzip_bytes',
    baseline,
    current,
    reason: 'A synthetic measurement exercises sequential review.',
    cleanup_plan: 'Remove the synthetic measurement after this policy test.',
    removal_issue: 'synthetic-example',
  });

  assert.doesNotThrow(() =>
    assertMetricRegressions(regression(115), [exception(100, 110), exception(110, 115)]),
  );
  assert.throws(
    () => assertMetricRegressions(regression(115), [exception(100, 105), exception(110, 115)]),
    /metric exception chain is invalid/,
  );
  assert.throws(
    () =>
      assertMetricRegressions(regression(115), [
        exception(100, 105),
        exception(100, 110),
        exception(110, 115),
      ]),
    /metric exception chain is invalid/,
  );
  assert.throws(
    () => assertMetricRegressions(regression(115), [exception(100, 110), exception(110, 100)]),
    /metric exception chain is invalid/,
  );
  assert.throws(
    () => assertMetricRegressions(regression(112), [exception(100, 110), exception(110, 115)]),
    /metric exception chain is invalid/,
  );
  assert.doesNotThrow(() => assertMetricRegressions([], []));
  assert.throws(
    () => assertMetricRegressions([], [exception(100, 110)]),
    /metric exception has no current regression/,
  );
  assert.doesNotThrow(() =>
    assertMetricRegressions(regression(112), [exception(100, 110), exception(110, 112)]),
  );
});

test('the metrics gate accepts only the exact delivery-exceptions v1 envelope', async () => {
  const { measureRepository } = await loadQualityModule();
  const directory = mkdtempSync(path.join(tmpdir(), 'valtally-metric-exceptions-'));
  const baselinePath = path.join(directory, 'baseline.json');
  const exceptionsPath = path.join(directory, 'exceptions.json');
  const invalidDocuments = [
    { schema_version: 2, exceptions: [] },
    { exceptions: [] },
    { schema_version: 1 },
    { schema_version: 1, exceptions: [], reviewed_by: 'synthetic-candidate-claim' },
  ];
  try {
    writeFileSync(
      baselinePath,
      `${JSON.stringify({
        schema_version: 1,
        status: 'initial_baseline',
        algorithm_version: 4,
        metrics: measureRepository(),
      })}\n`,
    );
    for (const document of invalidDocuments) {
      writeFileSync(exceptionsPath, `${JSON.stringify(document)}\n`);
      const result = spawnSync(
        process.execPath,
        [qualityModule.pathname, 'metrics', 'check', baselinePath, exceptionsPath],
        {
          encoding: 'utf8',
          env: { ...process.env, VALTALLY_PREVIOUS_BASELINE: '' },
        },
      );
      assert.notEqual(result.status, 0, 'the metrics gate accepted a malformed envelope');
      assert.equal(result.stdout, '');
      assert.match(result.stderr, /delivery exception register envelope is invalid/);
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('metric scope is complete for workspace manifests and production delivery roots', async () => {
  const { discoverMetricScope, validateMetricScope } = await loadQualityModule();
  const scope = readJson('docs/engineering/delivery-metric-scope.json');
  const discovered = discoverMetricScope();

  assert.doesNotThrow(() => validateMetricScope(scope, discovered));
  assert.throws(
    () =>
      validateMetricScope(scope, {
        ...discovered,
        workspace_manifests: [...discovered.workspace_manifests, 'apps/unclassified/package.json'],
      }),
    /metric scope does not classify every workspace manifest/,
  );
  for (const deployedSql of [
    'apps/server/migrations/0053_baseline.sql',
    'docker/postgres/roles.sql',
  ]) {
    assert.ok(discovered.production_sources.includes(deployedSql), `${deployedSql} is unmeasured`);
  }
  for (const explicitlyClassified of [
    'apps/server/src/config.test.ts',
    'apps/web/src/api/generated/valtally.ts',
    'scripts/trivy-image-secret-exceptions.json',
    'scripts/verify-delivery-quality.test.js',
  ]) {
    assert.ok(
      discovered.shipped_files.includes(explicitlyClassified),
      `${explicitlyClassified} escaped the shipped-file inventory`,
    );
  }
  for (const unmeasured of [
    'apps/server/src/config.test.ts',
    'apps/web/src/api/generated/valtally.ts',
    'scripts/trivy-image-secret-exceptions.json',
  ]) {
    assert.ok(
      !discovered.production_sources.includes(unmeasured),
      `${unmeasured} escaped its explicit non-production class`,
    );
  }
});

test('metric scope rejects an unknown shipped runtime file type', async () => {
  const { discoverMetricScope, validateMetricScope } = await loadQualityModule();
  const directory = mkdtempSync(path.join(tmpdir(), 'valtally-unknown-shipped-source-'));
  const scope = {
    schema_version: 1,
    workspace_manifests: [],
    non_runtime_workspaces: [],
    non_runtime_files: [],
    unmeasured_source_roots: [],
    bundle_asset_extensions: ['.js'],
    modules: [
      {
        name: 'synthetic',
        source_roots: ['apps/runtime/src'],
        source_files: [],
        entry_points: [],
      },
    ],
  };
  try {
    mkdirSync(path.join(directory, 'apps/runtime/src'), { recursive: true });
    writeFileSync(
      path.join(directory, 'apps/runtime/src/unclassified.mjs'),
      'export const synthetic = true;\n',
    );
    const discovered = discoverMetricScope(directory, scope);
    assert.throws(
      () => validateMetricScope(scope, discovered),
      /metric scope does not classify every shipped file/,
    );
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('every discovered non-root workspace has one source owner or explicit class', async () => {
  const { discoverMetricScope, validateMetricScope } = await loadQualityModule();
  const directory = mkdtempSync(path.join(tmpdir(), 'valtally-unowned-workspace-'));
  const scope = {
    schema_version: 1,
    workspace_manifests: [
      'package.json',
      'apps/known/package.json',
      'apps/unclassified/package.json',
    ],
    non_runtime_workspaces: [],
    non_runtime_files: [],
    unmeasured_source_roots: [],
    bundle_asset_extensions: ['.js'],
    modules: [
      {
        name: 'known',
        source_roots: ['apps/known/src'],
        source_files: [],
        entry_points: ['apps/known/src/index.ts'],
      },
    ],
  };
  try {
    for (const relative of [
      'package.json',
      'apps/known/package.json',
      'apps/unclassified/package.json',
    ]) {
      const file = path.join(directory, relative);
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(file, '{"private":true}\n');
    }
    for (const relative of ['apps/known/src/index.ts', 'apps/unclassified/src/index.ts']) {
      const file = path.join(directory, relative);
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(file, 'export const synthetic = true;\n');
    }
    const discovered = discoverMetricScope(directory, scope);
    assert.throws(
      () => validateMetricScope(scope, discovered),
      /metric scope does not classify every non-root workspace/,
    );
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('resolved dependency metrics count expanded and inline pnpm snapshots', async () => {
  const { measureRepository } = await loadQualityModule();
  const directory = mkdtempSync(path.join(tmpdir(), 'valtally-snapshot-count-'));
  const lockfilePath = path.join(directory, 'pnpm-lock.yaml');
  try {
    mkdirSync(path.join(directory, 'docs/engineering'), { recursive: true });
    mkdirSync(path.join(directory, 'apps/web/dist'), { recursive: true });
    mkdirSync(path.join(directory, 'apps/server/src'), { recursive: true });
    writeFileSync(path.join(directory, 'package.json'), '{"dependencies":{}}\n');
    writeFileSync(path.join(directory, 'apps/web/dist/index.html'), '<main></main>\n');
    writeFileSync(
      path.join(directory, 'apps/server/src/index.ts'),
      'export const synthetic = true;\n',
    );
    writeFileSync(
      path.join(directory, 'docs/engineering/delivery-metric-scope.json'),
      `${JSON.stringify({
        schema_version: 1,
        workspace_manifests: ['package.json'],
        non_runtime_workspaces: [],
        non_runtime_files: [],
        unmeasured_source_roots: [],
        bundle_asset_extensions: ['.html'],
        modules: [
          {
            name: 'synthetic',
            source_roots: ['apps/server/src'],
            source_files: [],
            entry_points: ['apps/server/src/index.ts'],
          },
        ],
      })}\n`,
    );
    writeFileSync(
      lockfilePath,
      [
        "lockfileVersion: '9.0'",
        '',
        'snapshots:',
        '',
        "  'expanded@1.0.0':",
        '    dependencies:',
        '      transitive: 1.0.0',
        '',
        "  'inline-a@1.0.0': {}",
        '',
        "  'inline-b@1.0.0': {}",
        '',
      ].join('\n'),
    );

    assert.equal(measureRepository(directory).dependencies.resolved, 3);
    writeFileSync(
      lockfilePath,
      `${readFileSync(lockfilePath, 'utf8')}  'added-inline@1.0.0': {}\n`,
    );
    assert.equal(measureRepository(directory).dependencies.resolved, 4);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('source metrics include shipped CSS and reserved basenames while excluding exact outputs', async () => {
  const { discoverMetricScope } = await loadQualityModule();
  const scope = readJson('docs/engineering/delivery-metric-scope.json');
  const directory = mkdtempSync(path.join(tmpdir(), 'valtally-source-exclusions-'));
  const shippedSources = [
    'apps/web/src/styles/shipped.css',
    'apps/server/src/test/shipped.ts',
    'apps/server/src/generated/shipped.ts',
    'apps/server/src/dist/shipped.ts',
  ];
  const intendedOutputs = [
    'apps/web/src/api/generated/client.ts',
    'apps/server/dist/server.js',
    'apps/web/dist/assets/app.js',
    'apps/server/test/integration/helper.ts',
    'apps/web/test/e2e/flow.ts',
    'apps/server/src/feature.test.ts',
    'scripts/verify-synthetic.test.js',
  ];
  try {
    for (const relative of [...shippedSources, ...intendedOutputs]) {
      const file = path.join(directory, relative);
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(file, 'export const synthetic = true;\n');
    }

    const discovered = discoverMetricScope(directory, scope).production_sources;
    for (const shipped of shippedSources) {
      assert.ok(discovered.includes(shipped), `${shipped} was excluded by basename`);
    }
    for (const output of intendedOutputs) {
      assert.ok(!discovered.includes(output), `${output} was included as production source`);
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('bundle metrics reject every unclassified shipped asset type', async () => {
  const { measureBundleDirectory } = await loadQualityModule();
  const directory = mkdtempSync(path.join(tmpdir(), 'valtally-bundle-scope-'));
  try {
    writeFileSync(path.join(directory, 'index.html'), '<main></main>');
    assert.doesNotThrow(() => measureBundleDirectory(directory, ['.html']));
    writeFileSync(path.join(directory, 'font.woff2'), randomBytes(8));
    assert.throws(
      () => measureBundleDirectory(directory, ['.html']),
      /web bundle contains an unclassified asset type/,
    );
    rmSync(path.join(directory, 'font.woff2'));
    writeFileSync(path.join(directory, 'entry.js.map'), '{}');
    assert.throws(
      () => measureBundleDirectory(directory, ['.html']),
      /web bundle contains an unclassified asset type/,
    );
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('bundle metrics recursively include files under source-reserved directory names', async () => {
  const { measureBundleDirectory } = await loadQualityModule();
  const directory = mkdtempSync(path.join(tmpdir(), 'valtally-bundle-recursive-'));
  try {
    const nested = path.join(directory, 'node_modules', 'generated', 'dist');
    mkdirSync(nested, { recursive: true });
    writeFileSync(path.join(directory, 'index.html'), '<main></main>');
    writeFileSync(path.join(nested, 'entry.js'), 'export const shipped = true;');

    const measured = measureBundleDirectory(directory, ['.html', '.js']);
    assert.equal(measured.assets, 2);
    assert.equal(
      measured.raw_bytes,
      Buffer.byteLength('<main></main>') + Buffer.byteLength('export const shipped = true;'),
    );
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('SQL participates in real module size and duplication measurement only', async () => {
  const { measureModule } = await loadQualityModule();
  const directory = mkdtempSync(path.join(tmpdir(), 'valtally-sql-metrics-'));
  try {
    const sourceRoot = path.join(directory, 'postgres');
    mkdirSync(sourceRoot, { recursive: true });
    const duplicatedSql = Array.from({ length: 50 }, (_, index) => `column_${index}`).join(' ');
    writeFileSync(path.join(sourceRoot, 'roles.sql'), `-- synthetic comment\n${duplicatedSql}\n`);
    writeFileSync(
      path.join(sourceRoot, 'database.sql'),
      `-- synthetic comment\n${duplicatedSql}\n`,
    );

    const measured = measureModule(
      {
        name: 'synthetic-sql',
        source_roots: ['postgres'],
        source_files: [],
        entry_points: [],
      },
      directory,
    );
    assert.equal(measured.files, 2);
    assert.equal(measured.production_lines, 2);
    assert.equal(measured.functions, 0);
    assert.equal(measured.complexity_decisions, 0);
    assert.ok(measured.duplicated_windows > 0);
    assert.equal(measured.dead_files, 0);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('duplicate metrics count every excess owner occurrence', async () => {
  const { duplicationMetrics } = await loadQualityModule();
  const source = Array.from({ length: 50 }, (_, index) => `token_${index}`).join(' ');
  const twice = duplicationMetrics(
    new Map([
      ['/synthetic/first.ts', source],
      ['/synthetic/second.ts', source],
    ]),
  );
  const threeTimes = duplicationMetrics(
    new Map([
      ['/synthetic/first.ts', source],
      ['/synthetic/second.ts', source],
      ['/synthetic/third.ts', source],
    ]),
  );

  assert.deepEqual(twice, { duplicated_windows: 1, duplication_ppm: 500000 });
  assert.deepEqual(threeTimes, { duplicated_windows: 2, duplication_ppm: 666667 });
});

test('JavaScript, TypeScript, and shell top-level decisions are counted exactly once', async () => {
  const { functionComplexities } = await loadQualityModule();
  const decisionCount = (units) => units.reduce((total, complexity) => total + complexity - 1, 0);

  assert.deepEqual(
    functionComplexities('/synthetic/functionless.ts', 'if (ready) { run(); }'),
    [2],
  );
  const typescriptUnits = functionComplexities(
    '/synthetic/mixed.ts',
    'if (topLevel) { run(); }\nfunction nested() { if (inside) { run(); } }\n',
  );
  assert.equal(typescriptUnits.length, 2);
  assert.equal(decisionCount(typescriptUnits), 2);

  assert.deepEqual(
    functionComplexities('/synthetic/functionless.sh', 'if true; then\n  printf ok\nfi\n'),
    [2],
  );
  const shellUnits = functionComplexities(
    '/synthetic/mixed.sh',
    'if true; then\n  printf top\nfi\nworker() {\n  while false; do\n    printf nested\n  done\n}\n',
  );
  assert.equal(shellUnits.length, 2);
  assert.equal(decisionCount(shellUnits), 2);
});

test('logical assignments and individual shell case arms are counted exactly once', async () => {
  const { functionComplexities } = await loadQualityModule();

  assert.deepEqual(
    functionComplexities(
      '/synthetic/logical-assignments.ts',
      'ready &&= next();\nvalue ||= fallback();\noptional ??= fallback();\n',
    ),
    [4],
  );
  assert.deepEqual(
    functionComplexities(
      '/synthetic/one-case-arm.sh',
      'case "$value" in\n  ready) printf ready ;;\nesac\n',
    ),
    [2],
  );
  assert.deepEqual(
    functionComplexities(
      '/synthetic/two-case-arms.sh',
      'case "$value" in\n  ready) printf ready ;;\n  *) printf other ;;\nesac\n',
    ),
    [3],
  );
  assert.deepEqual(
    functionComplexities(
      '/synthetic/escaped-parenthesis-case-arm.sh',
      'case "$value" in\n  value\\() printf escaped ;;\nesac\n',
    ),
    [2],
  );
  assert.deepEqual(
    functionComplexities(
      '/synthetic/extended-pattern-case-arm.sh',
      'shopt -s extglob\ncase "$value" in\n  @(ready|waiting)) printf extended ;;\nesac\n',
    ),
    [2],
  );
});

test('an ordinary echo case argument does not hide a later shell case arm', async () => {
  const { functionComplexities } = await loadQualityModule();

  assert.deepEqual(
    functionComplexities(
      '/synthetic/case-argument.sh',
      'case "$value" in\n  first) echo case ;;\n  second) printf second ;;\nesac\n',
    ),
    [3],
  );
});

test('an ordinary echo esac argument does not close a shell case', async () => {
  const { functionComplexities } = await loadQualityModule();

  assert.deepEqual(
    functionComplexities(
      '/synthetic/esac-argument.sh',
      'case "$value" in\n  first) echo esac ;;\n  second) printf second ;;\nesac\n',
    ),
    [3],
  );
});

test('an array value named case does not hide a later shell case arm', async () => {
  const { functionComplexities } = await loadQualityModule();

  assert.deepEqual(
    functionComplexities(
      '/synthetic/array-case-word.sh',
      'case "$value" in\n  first) values=(case) ;;\n  second) printf second ;;\nesac\n',
    ),
    [3],
  );
});

test('an array value named esac does not close a shell case', async () => {
  const { functionComplexities } = await loadQualityModule();

  assert.deepEqual(
    functionComplexities(
      '/synthetic/array-esac-word.sh',
      'case "$value" in\n  first) values=(esac) ;;\n  second) printf second ;;\nesac\n',
    ),
    [3],
  );
});

test('a multiline single-quoted argument does not close a shell case', async () => {
  const { functionComplexities } = await loadQualityModule();

  assert.deepEqual(
    functionComplexities(
      '/synthetic/multiline-single-quoted-esac.sh',
      "worker() {\n  case \"$value\" in\n    first)\n      printf '%s' 'first line\nsecond line' esac\n      ;;\n    second) printf second ;;\n  esac\n}\n",
    ),
    [1, 3],
  );
});

test('a multiline double-quoted argument does not close a shell case', async () => {
  const { functionComplexities } = await loadQualityModule();

  assert.deepEqual(
    functionComplexities(
      '/synthetic/multiline-double-quoted-esac.sh',
      'worker() {\n  case "$value" in\n    first)\n      printf \'%s\' "first line\nsecond line" esac\n      ;;\n    second) printf second ;;\n  esac\n}\n',
    ),
    [1, 3],
  );
});

test('a multiline double quote resumed after substitution does not close a shell case', async () => {
  const { functionComplexities } = await loadQualityModule();

  assert.deepEqual(
    functionComplexities(
      '/synthetic/multiline-substitution-double-quoted-esac.sh',
      'worker() {\n  case "$value" in\n    first)\n      printf \'%s\' "first $(printf nested)\nsecond line" esac\n      ;;\n    second) printf second ;;\n  esac\n}\n',
    ),
    [1, 3],
  );
});

test('arithmetic commands retain real nested command substitutions', async () => {
  const { functionComplexities } = await loadQualityModule();

  assert.deepEqual(
    functionComplexities(
      '/synthetic/arithmetic-command-substitution.sh',
      'worker() {\n  (( case + esac + $(case "$value" in\n    ready) printf 1 ;;\n    *) printf 2 ;;\n  esac) ))\n}\n',
    ),
    [1, 3],
  );
});

test('arithmetic expansions retain real nested command substitutions', async () => {
  const { functionComplexities } = await loadQualityModule();

  assert.deepEqual(
    functionComplexities(
      '/synthetic/arithmetic-expansion-substitution.sh',
      'worker() {\n  value=$(( case + esac + $(case "$value" in\n    ready) printf 1 ;;\n    *) printf 2 ;;\n  esac) ))\n}\n',
    ),
    [1, 3],
  );
});

test('quoted arithmetic expansions retain real nested command substitutions', async () => {
  const { functionComplexities } = await loadQualityModule();

  assert.deepEqual(
    functionComplexities(
      '/synthetic/quoted-arithmetic-substitution.sh',
      'worker() {\n  value="$(( case + esac + $(case "$value" in\n    ready) printf 1 ;;\n    *) printf 2 ;;\n  esac) ))"\n}\n',
    ),
    [1, 3],
  );
});

test('outer case headers isolate nested command-substitution frames', async () => {
  const { functionComplexities } = await loadQualityModule();

  assert.deepEqual(
    functionComplexities(
      '/synthetic/case-header-command-substitution.sh',
      'worker() {\n  case "$(case "$inner" in\n    ready) printf ready ;;\n    *) printf other ;;\n  esac)" in\n    ready) printf ready ;;\n    *) printf outer ;;\n  esac\n}\n',
    ),
    [1, 5],
  );
});

test('outer case patterns isolate nested command-substitution frames', async () => {
  const { functionComplexities } = await loadQualityModule();

  assert.deepEqual(
    functionComplexities(
      '/synthetic/case-pattern-command-substitution.sh',
      'worker() {\n  case "$outer" in\n    "$(case "$inner" in\n      ready) printf ready ;;\n      *) printf other ;;\n    esac)") printf nested ;;\n    *) printf outer ;;\n  esac\n}\n',
    ),
    [1, 5],
  );
});

test('quoted and commented shell decision tokens remain inert', async () => {
  const { functionComplexities } = await loadQualityModule();

  assert.deepEqual(
    functionComplexities(
      '/synthetic/inert-shell-decisions.sh',
      "worker() {\n  printf '%s' 'if elif for while until && ||'\n  printf '%s' \"if elif for while until && ||\"\n  # if elif for while until && ||\n}\n",
    ),
    [1, 1],
  );
});

test('heredoc payloads remain inert and preserve function ownership', async () => {
  const { functionComplexities } = await loadQualityModule();

  assert.deepEqual(
    functionComplexities(
      '/synthetic/inert-heredoc-decisions.sh',
      "worker() {\n  cat <<'QUOTED_PAYLOAD'\nif elif for while until && ||\n}\nphantom() {\nQUOTED_PAYLOAD\n  cat <<PLAIN_PAYLOAD\nif elif for while until && ||\nPLAIN_PAYLOAD\n  until false; do\n    break\n  done\n}\n",
    ),
    [1, 2],
  );
});

test('here strings do not enter heredoc payload mode', async () => {
  const { functionComplexities } = await loadQualityModule();

  assert.deepEqual(
    functionComplexities(
      '/synthetic/here-string-ownership.sh',
      'first() {\n  cat <<<"$value"\n}\nsecond() {\n  until false; do\n    break\n  done\n}\n',
    ),
    [1, 1, 2],
  );
});

test('executable shell controls and list operators are counted exactly once', async () => {
  const { functionComplexities } = await loadQualityModule();

  assert.deepEqual(
    functionComplexities(
      '/synthetic/executable-shell-decisions.sh',
      'if true && false || true; then\n  until false; do\n    break\n  done\nfi\nworker() {\n  while false; do\n    true && false || true\n  done\n  for item in one; do\n    if true; then\n      :\n    elif false; then\n      :\n    fi\n  done\n}\n',
    ),
    [5, 7],
  );
});

test('arithmetic commands do not create shell case frames', async () => {
  const { functionComplexities } = await loadQualityModule();

  assert.deepEqual(
    functionComplexities(
      '/synthetic/arithmetic-command-case-words.sh',
      'case "$value" in\n  first)\n    ((case))\n    ((esac))\n    ((case++))\n    ((esac++))\n    ;;\n  second) printf second ;;\nesac\n',
    ),
    [3],
  );
});

test('arithmetic expansions do not create shell case frames', async () => {
  const { functionComplexities } = await loadQualityModule();

  assert.deepEqual(
    functionComplexities(
      '/synthetic/arithmetic-expansion-case-words.sh',
      'case "$value" in\n  first)\n    first_value=$((case))\n    second_value=$((esac))\n    third_value=$((case++))\n    fourth_value=$((esac++))\n    ;;\n  second) printf second ;;\nesac\n',
    ),
    [3],
  );
});

test('quoted and unquoted command substitutions retain nested shell case frames', async () => {
  const { functionComplexities } = await loadQualityModule();

  assert.deepEqual(
    functionComplexities(
      '/synthetic/ordinary-quoted-case-words.sh',
      'case "$value" in\n  first) printf \'%s\' "case esac" ;;\n  second) printf second ;;\nesac\n',
    ),
    [3],
  );
  assert.deepEqual(
    functionComplexities(
      '/synthetic/unquoted-command-substitution-case.sh',
      'case "$outer" in\n  first)\n    result=$(case "$inner" in\n      ready) printf ready ;;\n      *) printf other ;;\n    esac)\n    ;;\n  *) printf fallback ;;\nesac\n',
    ),
    [5],
  );
  assert.deepEqual(
    functionComplexities(
      '/synthetic/quoted-command-substitution-case.sh',
      'case "$outer" in\n  first)\n    result="$(case "$inner" in\n      ready) printf ready ;;\n      *) printf other ;;\n    esac)"\n    ;;\n  *) printf fallback ;;\nesac\n',
    ),
    [5],
  );
});

test('genuine nested shell cases retain every inner and outer arm', async () => {
  const { functionComplexities } = await loadQualityModule();

  assert.deepEqual(
    functionComplexities(
      '/synthetic/nested-case.sh',
      'case "$outer" in\n  first)\n    case "$inner" in\n      ready) printf ready ;;\n      *) printf other ;;\n    esac\n    ;;\n  *) printf fallback ;;\nesac\n',
    ),
    [5],
  );
});

test('dead-file analysis uses explicit entry points for shell sources', async () => {
  const { deadFileCount } = await loadQualityModule();
  const entry = '/synthetic/entry.sh';
  const orphan = '/synthetic/orphan.sh';
  const files = [entry, orphan];
  const sources = new Map([
    [entry, '#!/bin/sh\nprintf entry\n'],
    [orphan, '#!/bin/sh\nprintf orphan\n'],
  ]);

  assert.equal(deadFileCount(files, sources, [entry]), 1);
});

test('implicit ambient declarations do not hide genuinely unused runtime files', async () => {
  const { deadFileCount } = await loadQualityModule();
  const entry = '/synthetic/entry.ts';
  const declaration = '/synthetic/build-globals.d.ts';
  const orphan = '/synthetic/orphan.ts';
  const sources = new Map([
    [entry, 'export const version = __SYNTHETIC_BUILD__.version;\n'],
    [declaration, 'declare const __SYNTHETIC_BUILD__: { readonly version: string };\n'],
    [orphan, 'export const unused = true;\n'],
  ]);

  assert.equal(deadFileCount([entry, declaration], sources, [entry]), 0);
  assert.equal(deadFileCount([entry, declaration, orphan], sources, [entry]), 1);
});

test('absolute decision and duplicate counts resist rate dilution', async () => {
  const { compareMetrics } = await loadQualityModule();
  const previous = {
    dependencies: {},
    bundle: {},
    modules: {
      delivery: {
        complexity_max: 10,
        complexity_per_function_ppm: 10,
        complexity_decisions: 20,
        duplicated_windows: 2,
        duplication_ppm: 10,
        dead_files: 0,
      },
    },
  };
  const current = clone(previous);
  Object.assign(current.modules.delivery, {
    complexity_per_function_ppm: 5,
    complexity_decisions: 21,
    duplicated_windows: 3,
    duplication_ppm: 5,
  });

  assert.deepEqual(
    compareMetrics(previous, current).map(({ metric }) => metric),
    ['modules.delivery.complexity_decisions', 'modules.delivery.duplicated_windows'],
  );
});

test('delivery-invoked source entry points are not classified as dead files', async () => {
  const { discoverMetricScope, measureModule } = await loadQualityModule();
  const root = fileURLToPath(repoRoot);
  const scope = readJson('docs/engineering/delivery-metric-scope.json');
  const web = scope.modules.find((module) => module.name === 'web');
  const sources = discoverMetricScope(root, scope).production_sources;
  const baseline = measureModule(web, root, sources).dead_files;
  // These files are invoked by delivery/HTML instead of a runtime import. Other
  // genuinely unreachable sources must remain visible in the metric.
  for (const entry of [
    'apps/web/src/i18n/lazy-catalog-output.ts',
    'apps/web/public/appearance.js',
  ]) {
    assert.ok(web.entry_points.includes(entry), `${entry} is not registered`);
    const withoutEntry = {
      ...web,
      entry_points: web.entry_points.filter((file) => file !== entry),
    };
    assert.equal(measureModule(withoutEntry, root, sources).dead_files, baseline + 1, entry);
  }
});

test('the measured baseline and exception register are versioned', async () => {
  const { validateMetricExceptionRegister } = await loadQualityModule();
  const baseline = readJson('docs/engineering/delivery-baseline.json');
  const exceptions = readJson('docs/engineering/delivery-exceptions.json');

  assert.equal(baseline.schema_version, 1);
  assert.equal(baseline.status, 'initial_baseline');
  assert.equal(baseline.algorithm_version, 4);
  assert.ok(baseline.metrics.dependencies.production > 0);
  assert.ok(baseline.metrics.bundle.gzip_bytes > 0);
  assert.deepEqual(validateMetricExceptionRegister(exceptions), exceptions.exceptions);
});

test('the agent-eval seed and report cover exactly the three M0 task families', async () => {
  const { validateAgentEval, validateAgentEvalSeed } = await loadQualityModule();
  const seed = readJson('evals/agent/seed.json');
  const report = readJson('evals/agent/baseline-report.json');

  assert.doesNotThrow(() => validateAgentEvalSeed(seed, expectedChecks));
  assert.doesNotThrow(() => validateAgentEval(seed, report, expectedChecks));
  const tamperedReport = clone(report);
  tamperedReport.cases[0].commit = '0'.repeat(40);
  assert.throws(
    () => validateAgentEval(seed, tamperedReport, expectedChecks),
    /agent-eval report disagrees with its seed/,
  );
  const forgedQualification = clone(report);
  forgedQualification.repeated_trials.instruction_change_qualified = true;
  assert.throws(
    () => validateAgentEval(seed, forgedQualification, expectedChecks),
    /true !== false|Expected values to be strictly equal/,
  );
  const tamperedSeed = clone(seed);
  tamperedSeed.cases[0].outcome = 'A changed outcome that the committed report does not grade.';
  assert.throws(
    () => validateAgentEval(tamperedSeed, report, expectedChecks),
    /agent-eval report disagrees with its seed/,
  );
  const extendedSeed = clone(seed);
  extendedSeed.cases[0].unbound_contract_field = 'A new contract field must change the digest.';
  assert.throws(
    () => validateAgentEval(extendedSeed, report, expectedChecks),
    /agent-eval seed is invalid/,
  );
  for (const [index, testCase] of seed.cases.entries()) {
    assert.equal(report.cases[index].outcome, testCase.outcome);
    assert.match(report.cases[index].case_contract_sha256, /^[0-9a-f]{64}$/);
    assert.deepEqual(report.cases[index].trial_disposition, {
      task: 'historical_focused_candidate_present',
      regressions: 'not_replayed_in_initial_baseline',
    });
  }
  assert.deepEqual(
    seed.cases.map(({ family }) => family),
    ['database-migration', 'api-backed-flow', 'localized-ui-flow'],
  );
  assert.ok(!JSON.stringify(seed).match(/receipt|token|password|financial description/i));
});

test('the agent-eval policy anchor is one exact owner-authorized epoch', async () => {
  const { validateAgentEvalPolicyAnchor } = await loadQualityModule();
  const anchor = readJson('evals/agent/policy-anchor.json');

  assert.doesNotThrow(() => validateAgentEvalPolicyAnchor(anchor));
  for (const invalid of [
    { ...anchor, schema_version: 2 },
    { ...anchor, policy_epoch: 1 },
    { ...anchor, authorized_task: 'synthetic-example' },
    { ...anchor, reason: `${anchor.reason} changed` },
    { ...anchor, extra: true },
  ]) {
    assert.throws(
      () => validateAgentEvalPolicyAnchor(invalid),
      /agent-eval policy anchor is invalid/,
    );
  }
});

test('the policy-anchor reader hides missing and malformed input', async () => {
  const { readAgentEvalPolicyAnchor } = await loadQualityModule();
  const temporaryRoot = mkdtempSync(path.join(tmpdir(), 'valtally-agent-eval-policy-anchor-'));
  const missing = path.join(temporaryRoot, 'missing.json');
  const malformed = path.join(temporaryRoot, 'malformed.json');

  try {
    writeFileSync(malformed, '{"schema_version":');
    for (const candidate of [missing, malformed]) {
      assert.throws(
        () => readAgentEvalPolicyAnchor(candidate),
        /agent-eval policy anchor is invalid/,
      );
    }
  } finally {
    rmSync(temporaryRoot, { recursive: true, force: true });
  }
});

test('policy epoch 3 has one exact append-only schema and immutable predecessor', async () => {
  const { validateAgentEvalPolicyEpoch3 } = await loadQualityModule();
  const policy = readJson('evals/agent/policy-epoch-3.json');
  const trialsText = read('evals/agent/policy-epoch-3-trials.json');
  const trialsDigest = createHash('sha256').update(trialsText).digest('hex');
  const inventory = readJson('evals/agent/harness-paths.json');

  assert.equal(
    createHash('sha256').update(read('evals/agent/policy-anchor.json')).digest('hex'),
    '1b32899eb30f7f08c6bccbaf582f1ec0253490d09ab6227588b76211bed0044a',
  );
  assert.deepEqual(policy, {
    schema_version: 1,
    policy_epoch: 3,
    predecessor_policy_epoch: 2,
    predecessor_path: 'evals/agent/policy-anchor.json',
    authorized_task: 'classify-compose-input',
    reason:
      'Reclassify exact compose.yaml as feature-maintained deployment evidence under mandatory architecture, compose, supply-chain, and reproducible gates.',
    feature_maintained_path: 'compose.yaml',
    required_gates: expectedPolicyEpoch3RequiredGates,
    trial_report_path: 'evals/agent/policy-epoch-3-trials.json',
    trial_report_sha256: trialsDigest,
  });
  assert.deepEqual(inventory, {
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
  });
  assert.doesNotThrow(() =>
    validateAgentEvalPolicyEpoch3(policy, trialsText, expectedChecks, inventory),
  );

  for (const mutate of [
    (candidate) => {
      candidate.schema_version = 2;
    },
    (candidate) => {
      candidate.policy_epoch = 4;
    },
    (candidate) => {
      candidate.predecessor_policy_epoch = 1;
    },
    (candidate) => {
      candidate.predecessor_path = 'evals/agent/candidate-selected.json';
    },
    (candidate) => {
      candidate.authorized_task = 'synthetic-example';
    },
    (candidate) => {
      candidate.reason = `${candidate.reason} changed`;
    },
    (candidate) => {
      candidate.feature_maintained_path = 'compose.override.yaml';
    },
    (candidate) => {
      candidate.required_gates.pop();
    },
    (candidate) => {
      candidate.required_gates.reverse();
    },
    (candidate) => {
      candidate.trial_report_path = 'evals/agent/candidate-trials.json';
    },
    (candidate) => {
      candidate.trial_report_sha256 = '0'.repeat(64);
    },
    (candidate) => {
      candidate.extra = true;
    },
  ]) {
    const candidate = clone(policy);
    mutate(candidate);
    assert.throws(
      () => validateAgentEvalPolicyEpoch3(candidate, trialsText, expectedChecks, inventory),
      /agent-eval policy epoch 3 is invalid/,
    );
  }

  assert.throws(
    () =>
      validateAgentEvalPolicyEpoch3(
        policy,
        trialsText,
        expectedChecks.filter((gate) => gate !== 'compose'),
        inventory,
      ),
    /agent-eval policy epoch 3 is invalid/,
  );
  for (const mutateInventory of [
    (candidate) => {
      candidate.exact_paths = candidate.exact_paths.filter((entry) => entry !== 'package.json');
    },
    (candidate) => {
      candidate.exact_paths.push('compose.override.yaml');
    },
    (candidate) => {
      candidate.basenames = [];
    },
    (candidate) => {
      candidate.file_prefixes.pop();
    },
    (candidate) => {
      candidate.path_prefixes = candidate.path_prefixes.filter(
        (entry) => entry !== '.github/workflows/',
      );
    },
  ]) {
    const candidateInventory = clone(inventory);
    mutateInventory(candidateInventory);
    assert.throws(
      () => validateAgentEvalPolicyEpoch3(policy, trialsText, expectedChecks, candidateInventory),
      /agent-eval policy epoch 3 is invalid/,
    );
  }
});

test('the epoch-3 reader hides missing malformed and hand-edited artifacts', async () => {
  const { readAgentEvalPolicyEpoch3 } = await loadQualityModule();
  const temporaryRoot = mkdtempSync(path.join(tmpdir(), 'valtally-agent-eval-epoch-3-reader-'));
  const policyPath = path.join(temporaryRoot, 'policy.json');
  const trialsPath = path.join(temporaryRoot, 'trials.json');
  const missingPath = path.join(temporaryRoot, 'missing.json');
  const policyText = read('evals/agent/policy-epoch-3.json');
  const trialsText = read('evals/agent/policy-epoch-3-trials.json');
  const inventory = readJson('evals/agent/harness-paths.json');

  try {
    writeFileSync(policyPath, policyText);
    writeFileSync(trialsPath, trialsText);
    assert.doesNotThrow(() =>
      readAgentEvalPolicyEpoch3(policyPath, trialsPath, expectedChecks, inventory),
    );
    for (const [candidatePolicy, candidateTrials] of [
      [missingPath, trialsPath],
      [policyPath, missingPath],
    ]) {
      assert.throws(
        () =>
          readAgentEvalPolicyEpoch3(candidatePolicy, candidateTrials, expectedChecks, inventory),
        /agent-eval policy epoch 3 is invalid/,
      );
    }

    writeFileSync(policyPath, '{"schema_version":');
    assert.throws(
      () => readAgentEvalPolicyEpoch3(policyPath, trialsPath, expectedChecks, inventory),
      /agent-eval policy epoch 3 is invalid/,
    );
    writeFileSync(policyPath, policyText);
    writeFileSync(trialsPath, '{"schema_version":');
    assert.throws(
      () => readAgentEvalPolicyEpoch3(policyPath, trialsPath, expectedChecks, inventory),
      /agent-eval policy epoch 3 is invalid/,
    );
    const handEditedTrials = JSON.parse(trialsText);
    handEditedTrials.cases[0].changed_paths.push('apps/web/src/main.tsx');
    writeFileSync(trialsPath, `${JSON.stringify(handEditedTrials)}\n`);
    assert.throws(
      () => readAgentEvalPolicyEpoch3(policyPath, trialsPath, expectedChecks, inventory),
      /agent-eval policy epoch 3 is invalid/,
    );
  } finally {
    rmSync(temporaryRoot, { recursive: true, force: true });
  }
});

test('policy epoch 3 rejects a coordinated digest over noncanonical trial bytes', async () => {
  const { readAgentEvalPolicyEpoch3, validateAgentEvalPolicyEpoch3 } = await loadQualityModule();
  const temporaryRoot = mkdtempSync(path.join(tmpdir(), 'valtally-agent-eval-epoch-3-bytes-'));
  const policyPath = path.join(temporaryRoot, 'policy.json');
  const trialsPath = path.join(temporaryRoot, 'trials.json');
  const inventory = readJson('evals/agent/harness-paths.json');
  const noncanonicalTrialsText = `${read('evals/agent/policy-epoch-3-trials.json')}\n`;
  const policy = {
    ...readJson('evals/agent/policy-epoch-3.json'),
    trial_report_sha256: createHash('sha256').update(noncanonicalTrialsText).digest('hex'),
  };

  try {
    assert.throws(
      () =>
        validateAgentEvalPolicyEpoch3(policy, noncanonicalTrialsText, expectedChecks, inventory),
      /agent-eval policy epoch 3 is invalid/,
    );
    writeFileSync(policyPath, `${JSON.stringify(policy, null, 2)}\n`);
    writeFileSync(trialsPath, noncanonicalTrialsText);
    assert.throws(
      () => readAgentEvalPolicyEpoch3(policyPath, trialsPath, expectedChecks, inventory),
      /agent-eval policy epoch 3 is invalid/,
    );
  } finally {
    rmSync(temporaryRoot, { recursive: true, force: true });
  }
});

test('policy epoch 3 evaluates every case repetition and policy epoch independently', async () => {
  const { agentEvalPolicyDecision, generateAgentEvalPolicyEpoch3Trials } =
    await loadQualityModule();
  const inventory = readJson('evals/agent/harness-paths.json');
  const report = readJson('evals/agent/policy-epoch-3-trials.json');
  const calls = [];

  generateAgentEvalPolicyEpoch3Trials(
    inventory,
    (policyEpoch, changedPaths, candidateInventory) => {
      calls.push({ policy_epoch: policyEpoch, changed_paths: [...changedPaths] });
      return agentEvalPolicyDecision(policyEpoch, changedPaths, candidateInventory);
    },
  );

  assert.equal(calls.length, 5 * 3 * 2);
  assert.deepEqual(
    calls,
    report.cases.flatMap((testCase) =>
      testCase.repetitions.flatMap(() =>
        [2, 3].map((policyEpoch) => ({
          policy_epoch: policyEpoch,
          changed_paths: testCase.changed_paths,
        })),
      ),
    ),
  );
});

test('policy epoch 3 trials reproduce fixed cases and byte-identical decisions three times', async () => {
  const { generateAgentEvalPolicyEpoch3Trials, validateAgentEvalPolicyEpoch3Trials } =
    await loadQualityModule();
  const inventory = readJson('evals/agent/harness-paths.json');
  const report = readJson('evals/agent/policy-epoch-3-trials.json');
  const generated = generateAgentEvalPolicyEpoch3Trials(inventory);

  assert.deepEqual(report, generated);
  assert.doesNotThrow(() => validateAgentEvalPolicyEpoch3Trials(report, inventory));
  assert.deepEqual(
    report.cases.map(({ id, changed_paths: changedPaths }) => [id, changedPaths]),
    [
      ['compose-only', ['compose.yaml']],
      ['compose-with-product-source', ['compose.yaml', 'apps/server/src/index.ts']],
      ['compose-with-dockerfile', ['compose.yaml', 'docker/Dockerfile']],
      ['compose-with-verifier', ['compose.yaml', 'scripts/verify-delivery-quality.js']],
      ['compose-with-nested-agents', ['compose.yaml', 'nested/AGENTS.md']],
    ],
  );
  for (const testCase of report.cases) {
    assert.deepEqual(
      testCase.repetitions.map(({ repetition }) => repetition),
      [1, 2, 3],
    );
    assert.equal(testCase.repetitions.length, 3);
    assert.ok(
      testCase.repetitions
        .slice(1)
        .every(
          ({ decisions }) =>
            JSON.stringify(decisions) === JSON.stringify(testCase.repetitions[0].decisions),
        ),
      `${testCase.id} repeated decisions differ`,
    );
  }

  const byId = Object.fromEntries(report.cases.map((testCase) => [testCase.id, testCase]));
  assert.deepEqual(byId['compose-only'].repetitions[0].decisions, [
    { policy_epoch: 2, disposition: 'protected', protected_paths: ['compose.yaml'] },
    { policy_epoch: 3, disposition: 'feature-maintained', protected_paths: [] },
  ]);
  assert.deepEqual(byId['compose-with-product-source'].repetitions[0].decisions, [
    { policy_epoch: 2, disposition: 'protected', protected_paths: ['compose.yaml'] },
    { policy_epoch: 3, disposition: 'feature-maintained', protected_paths: [] },
  ]);
  for (const [id, protectedPath] of [
    ['compose-with-dockerfile', 'docker/Dockerfile'],
    ['compose-with-verifier', 'scripts/verify-delivery-quality.js'],
    ['compose-with-nested-agents', 'nested/AGENTS.md'],
  ]) {
    assert.deepEqual(byId[id].repetitions[0].decisions, [
      {
        policy_epoch: 2,
        disposition: 'protected',
        protected_paths: ['compose.yaml', protectedPath],
      },
      { policy_epoch: 3, disposition: 'protected', protected_paths: [protectedPath] },
    ]);
  }

  for (const mutate of [
    (candidate) => {
      candidate.cases.pop();
    },
    (candidate) => {
      candidate.cases.reverse();
    },
    (candidate) => {
      candidate.cases[1] = clone(candidate.cases[0]);
    },
    (candidate) => {
      candidate.cases[0].repetitions.pop();
    },
    (candidate) => {
      candidate.cases[0].repetitions.reverse();
    },
    (candidate) => {
      candidate.cases[0].repetitions[1].repetition = 1;
    },
    (candidate) => {
      candidate.cases[0].changed_paths.push('apps/web/src/main.tsx');
    },
    (candidate) => {
      candidate.cases[0].repetitions[0].decisions[1].disposition = 'protected';
    },
    (candidate) => {
      candidate.extra = true;
    },
  ]) {
    const candidate = clone(report);
    mutate(candidate);
    assert.throws(
      () => validateAgentEvalPolicyEpoch3Trials(candidate, inventory),
      /agent-eval policy epoch 3 trials are invalid/,
    );
  }
});

test('the epoch-3 trial artifact is writable only as exact generator output', () => {
  const temporaryRoot = mkdtempSync(path.join(tmpdir(), 'valtally-agent-eval-epoch-3-trials-'));
  const reportPath = path.join(temporaryRoot, 'trials.json');

  try {
    const result = spawnSync(
      process.execPath,
      [qualityModule.pathname, 'agent-eval', 'policy-epoch-3-trials-write', reportPath],
      { encoding: 'utf8' },
    );
    assert.equal(result.status, 0, result.stderr);
    assert.equal(readFileSync(reportPath, 'utf8'), read('evals/agent/policy-epoch-3-trials.json'));
  } finally {
    rmSync(temporaryRoot, { recursive: true, force: true });
  }
});

test('the strict agent-eval seed validator rejects unsafe or weakened contracts', async () => {
  const { validateAgentEvalSeed } = await loadQualityModule();
  const seed = readJson('evals/agent/seed.json');

  for (const mutate of [
    (candidate) => {
      candidate.cases[0].id = 'unsafe\ninjected';
    },
    (candidate) => {
      candidate.cases[0].commit = '--output=synthetic-path';
    },
    (candidate) => {
      candidate.cases[1].id = candidate.cases[0].id;
    },
    (candidate) => {
      candidate.cases[0].graders.pop();
    },
    (candidate) => {
      candidate.cases[0].unexpected = true;
    },
    (candidate) => {
      candidate.cases.reverse();
    },
  ]) {
    const candidate = clone(seed);
    mutate(candidate);
    assert.throws(
      () => validateAgentEvalSeed(candidate, expectedChecks),
      /agent-eval seed is invalid/,
    );
  }
});

test('a snapshot cannot supply Git evidence or accept a partial revision chain', async () => {
  const { validateAgentEvalSeed } = await loadQualityModule();
  const seed = readJson('evals/agent/seed.json');
  assert.equal(seed.status, 'snapshot');
  const manifest = spawnSync(process.execPath, [qualityModule.pathname, 'agent-eval', 'manifest'], {
    cwd: repoRoot,
    encoding: 'utf8',
  });
  assert.notEqual(manifest.status, 0);
  assert.equal(manifest.stdout, '');
  assert.match(manifest.stderr, /requires a checkout with the original history/);
  seed.status = 'initial_seed';
  assert.throws(() => validateAgentEvalSeed(seed, expectedChecks), /agent-eval seed is invalid/);
  for (const [index, item] of seed.cases.entries()) {
    item.parent = String(index).repeat(40);
    item.commit = String(index + 1).repeat(40);
  }
  assert.doesNotThrow(() => validateAgentEvalSeed(seed, expectedChecks));
  seed.cases[1].parent = '9'.repeat(40);
  assert.throws(() => validateAgentEvalSeed(seed, expectedChecks), /agent-eval seed is invalid/);
});

test('invalid agent-eval CLI input emits no manifest and cannot modify a report', () => {
  const temporaryRoot = mkdtempSync(path.join(tmpdir(), 'valtally-agent-eval-invalid-'));
  const seedPath = path.join(temporaryRoot, 'seed.json');
  const reportPath = path.join(temporaryRoot, 'report.json');
  const seed = readJson('evals/agent/seed.json');
  seed.cases[0].id = 'unsafe\ninjected';
  writeFileSync(seedPath, `${JSON.stringify(seed)}\n`);
  const originalReport = randomBytes(32);
  writeFileSync(reportPath, originalReport);

  try {
    const manifest = spawnSync(
      process.execPath,
      [qualityModule.pathname, 'agent-eval', 'manifest', seedPath],
      { encoding: 'utf8' },
    );
    assert.notEqual(manifest.status, 0);
    assert.equal(manifest.stdout, '');

    const write = spawnSync(
      process.execPath,
      [qualityModule.pathname, 'agent-eval', 'write', seedPath, reportPath],
      { encoding: 'utf8' },
    );
    assert.notEqual(write.status, 0);
    assert.equal(write.stdout, '');
    assert.equal(
      Buffer.compare(readFileSync(reportPath), originalReport),
      0,
      'invalid agent-eval input modified the existing report',
    );
  } finally {
    rmSync(temporaryRoot, { recursive: true, force: true });
  }
});

test('agent-eval Git evidence rejects malformed and duplicate rows', async () => {
  const { parseEvalGitEvidence } = await loadQualityModule();
  const valid = 'safe-id\t1\t1\t2\t3\t4\t5';

  assert.equal(parseEvalGitEvidence(valid).get('safe-id').changed_files, 2);
  for (const evidence of [
    `${valid}\nsafe-id\t1\t1\t2\t3\t4\t5`,
    'unsafe\nid\t1\t1\t2\t3\t4\t5',
    'safe-id\ttrue\t1\t2\t3\t4\t5',
    'safe-id\t1\t1\t02\t3\t4\t5',
    'safe-id\t1\t1\t2\t3\t4',
    'safe-id\t1\t1\t2\t3\t4\t5\textra',
  ]) {
    assert.throws(() => parseEvalGitEvidence(evidence), /agent-eval Git evidence is invalid/);
  }
});

test('changed Git paths use a strict lossless NUL-terminated envelope', async () => {
  const { instructionHarnessChanges, parseChangedPathsEnvelope, validateAgentEval } =
    await loadQualityModule();
  const paths = ['.github/workflows/vérification.yml', 'scripts/verify-control-\n-\t-\u001f-é.sh'];
  const encoded = `hex-v1:${Buffer.from(`${paths.join('\0')}\0`).toString('hex')}`;
  const decoded = parseChangedPathsEnvelope(encoded);

  assert.ok(
    decoded.length === paths.length && decoded.every((entry, index) => entry === paths[index]),
    'changed-path envelope did not round-trip every path exactly',
  );
  const inventory = readJson('evals/agent/harness-paths.json');
  const protectedChanges = instructionHarnessChanges(decoded, inventory);
  assert.ok(
    protectedChanges.length === paths.length &&
      protectedChanges.every((entry, index) => entry === paths[index]),
    'encoded Unicode and control-bearing protected paths escaped qualification',
  );
  const seed = readJson('evals/agent/seed.json');
  const report = readJson('evals/agent/baseline-report.json');
  for (const changedPath of decoded) {
    assert.throws(
      () =>
        validateAgentEval(seed, report, expectedChecks, {
          changedPaths: [changedPath],
          harnessInventory: inventory,
          parentBaselinePresent: true,
        }),
      /instruction or eval-harness change lacks repeated-trial improvement evidence/,
    );
  }
  assert.deepEqual(parseChangedPathsEnvelope('hex-v1:'), []);
  for (const malformed of [
    '',
    'hex-v2:',
    'hex-v1:0',
    'hex-v1:GG',
    'hex-v1:00',
    'hex-v1:61',
    'hex-v1:610000',
    'hex-v1:ff00',
  ]) {
    assert.throws(
      () => parseChangedPathsEnvelope(malformed),
      /agent-eval changed-path evidence is invalid/,
    );
  }
});

test('policy epochs reclassify only exact compose.yaml and keep root companions protected', async () => {
  const { agentEvalPolicyDecision, instructionHarnessChanges } = await loadQualityModule();
  const inventory = readJson('evals/agent/harness-paths.json');

  assert.deepEqual(agentEvalPolicyDecision(2, ['compose.yaml'], inventory), {
    policy_epoch: 2,
    disposition: 'protected',
    protected_paths: ['compose.yaml'],
  });
  assert.deepEqual(agentEvalPolicyDecision(3, ['compose.yaml'], inventory), {
    policy_epoch: 3,
    disposition: 'feature-maintained',
    protected_paths: [],
  });
  assert.deepEqual(
    agentEvalPolicyDecision(3, ['compose.yaml', 'apps/server/src/index.ts'], inventory),
    { policy_epoch: 3, disposition: 'feature-maintained', protected_paths: [] },
  );
  assert.deepEqual(instructionHarnessChanges(['compose.yaml'], inventory), []);

  const companions = [
    'compose.yml',
    'compose.override.yaml',
    'compose.yaml.backup',
    'docker-compose.yml',
    'docker-compose.override.yaml',
  ];
  assert.deepEqual(instructionHarnessChanges(companions, inventory), companions);
  for (const companion of companions) {
    assert.deepEqual(agentEvalPolicyDecision(3, ['compose.yaml', companion], inventory), {
      policy_epoch: 3,
      disposition: 'protected',
      protected_paths: [companion],
    });
  }
});

test('instruction and eval-harness changes fail closed after the initial baseline', async () => {
  const { instructionHarnessChanges, validateAgentEval } = await loadQualityModule();
  const inventory = readJson('evals/agent/harness-paths.json');
  const seed = readJson('evals/agent/seed.json');
  const report = readJson('evals/agent/baseline-report.json');
  const changedPaths = [
    'AGENTS.md',
    'apps/server/src/index.ts',
    'apps/server/src/index.test.ts',
    '.dockerignore',
    '.gitignore',
    '.npmrc',
    '.prettierignore',
    '.prettierrc.json',
    'package.json',
    'apps/server/package.json',
    'apps/server/tsconfig.build.json',
    'apps/server/tsconfig.json',
    'apps/server/scripts/emit-openapi.js',
    'apps/web/orval.config.ts',
    'apps/web/package.json',
    'apps/web/tsconfig.json',
    '.github/workflows/future.yml',
    'scripts/verify-future.js',
    'scripts/verify-test.js',
    'scripts/verify-delivery-quality.test.js',
    'docker/Dockerfile',
    'compose.yaml',
    'pnpm-lock.yaml',
    'pnpm-workspace.yaml',
    'eslint.config.js',
    'vitest.config.ts',
    'apps/web/playwright.config.ts',
    'apps/web/vite.config.ts',
    'apps/web/src/i18n/lazy-catalog-output.ts',
    'tsconfig.base.json',
    'tsconfig.json',
    'scripts/verify-tenancy-conformance.js',
    'scripts/trivy-image-secret-exceptions.json',
    'docs/engineering/agent-development.md',
    'docs/engineering/delivery-metric-scope.json',
    'evals/agent/seed.json',
    'evals/agent/policy-anchor.json',
    'nested/AGENTS.md',
    'scripts/verify-delivery-quality.js',
  ];

  assert.equal(inventory.schema_version, 1);
  assert.deepEqual(instructionHarnessChanges(changedPaths, inventory), [
    'AGENTS.md',
    '.dockerignore',
    '.gitignore',
    '.npmrc',
    '.prettierignore',
    '.prettierrc.json',
    'package.json',
    'apps/server/package.json',
    'apps/server/tsconfig.build.json',
    'apps/server/tsconfig.json',
    'apps/web/orval.config.ts',
    'apps/web/package.json',
    'apps/web/tsconfig.json',
    '.github/workflows/future.yml',
    'scripts/verify-future.js',
    'scripts/verify-test.js',
    'docker/Dockerfile',
    'pnpm-lock.yaml',
    'pnpm-workspace.yaml',
    'eslint.config.js',
    'vitest.config.ts',
    'apps/web/playwright.config.ts',
    'apps/web/vite.config.ts',
    'apps/web/src/i18n/lazy-catalog-output.ts',
    'tsconfig.base.json',
    'tsconfig.json',
    'scripts/verify-tenancy-conformance.js',
    'scripts/trivy-image-secret-exceptions.json',
    'docs/engineering/agent-development.md',
    'docs/engineering/delivery-metric-scope.json',
    'evals/agent/seed.json',
    'evals/agent/policy-anchor.json',
    'nested/AGENTS.md',
    'scripts/verify-delivery-quality.js',
  ]);
  assert.deepEqual(
    instructionHarnessChanges(['evals/agent/harness-paths.json'], {
      ...inventory,
      exact_paths: ['apps/web/src/i18n/lazy-catalog-output.ts', 'evals/agent/harness-paths.json'],
      file_prefixes: [],
      path_prefixes: [],
    }),
    ['evals/agent/harness-paths.json'],
  );
  assert.doesNotThrow(() =>
    validateAgentEval(seed, report, expectedChecks, {
      changedPaths,
      harnessInventory: inventory,
      parentBaselinePresent: false,
    }),
  );
  assert.throws(
    () =>
      validateAgentEval(seed, report, expectedChecks, {
        changedPaths,
        harnessInventory: inventory,
        parentBaselinePresent: true,
      }),
    /instruction or eval-harness change lacks repeated-trial improvement evidence/,
  );
});

test('feature-maintained evidence uses its dedicated repository gates', async () => {
  const { instructionHarnessChanges, validateAgentEval } = await loadQualityModule();
  const inventory = readJson('evals/agent/harness-paths.json');
  const seed = readJson('evals/agent/seed.json');
  const report = readJson('evals/agent/baseline-report.json');
  const featureEvidence = [
    'apps/server/scripts/emit-openapi.js',
    'docs/engineering/tenancy-conformance.json',
    'docs/engineering/tenancy-conformance.md',
    'scripts/verify-delivery-quality.test.js',
    'scripts/verify-tenancy-conformance.test.js',
    'scripts/verify-harness.test.sh',
  ];

  assert.deepEqual(instructionHarnessChanges(featureEvidence, inventory), []);
  assert.doesNotThrow(() =>
    validateAgentEval(seed, report, expectedChecks, {
      changedPaths: featureEvidence,
      harnessInventory: inventory,
      parentBaselinePresent: true,
    }),
  );
});

test('all evaluator and script paths remain protected recursively', async () => {
  const { instructionHarnessChanges } = await loadQualityModule();
  const inventory = readJson('evals/agent/harness-paths.json');
  const protectedPaths = [
    'evals/security/future-grader.js',
    'evals/agent/future-grader.js',
    'scripts/nested/verify-future.test.js',
    'scripts/nested/runtime-helper.js',
  ];

  assert.deepEqual(instructionHarnessChanges(protectedPaths, inventory), protectedPaths);
});

test('only verifier fixtures executed by dedicated gates are feature-maintained', async () => {
  const { instructionHarnessChanges, validateAgentEval } = await loadQualityModule();
  const inventory = readJson('evals/agent/harness-paths.json');
  const seed = readJson('evals/agent/seed.json');
  const report = readJson('evals/agent/baseline-report.json');
  const undiscoveredLookalikes = [
    'scripts/verify-future.test.js',
    'scripts/verify-future.test.ts',
    'scripts/verify-future.test.sh',
  ];

  assert.deepEqual(
    instructionHarnessChanges(undiscoveredLookalikes, inventory),
    undiscoveredLookalikes,
  );
  assert.throws(
    () =>
      validateAgentEval(seed, report, expectedChecks, {
        changedPaths: undiscoveredLookalikes,
        harnessInventory: inventory,
        parentBaselinePresent: true,
      }),
    /instruction or eval-harness change lacks repeated-trial improvement evidence/,
  );
});

test('the policy bootstrap accepts only its exact protected transition', async () => {
  const { validateAgentEval } = await loadQualityModule();
  const inventory = readJson('evals/agent/harness-paths.json');
  const seed = readJson('evals/agent/seed.json');
  const report = readJson('evals/agent/baseline-report.json');
  const authorizedTransition = [
    'evals/agent/harness-paths.json',
    'evals/agent/policy-anchor.json',
    'scripts/verify-delivery-quality.js',
    'scripts/verify.sh',
  ];
  const qualification = {
    harnessInventory: inventory,
    parentBaselinePresent: true,
    policyBootstrap: true,
  };

  assert.doesNotThrow(() =>
    validateAgentEval(seed, report, expectedChecks, {
      ...qualification,
      changedPaths: authorizedTransition,
    }),
  );
  for (const changedPaths of [
    authorizedTransition.slice(0, -1),
    [...authorizedTransition, 'AGENTS.md'],
  ]) {
    assert.throws(
      () =>
        validateAgentEval(seed, report, expectedChecks, {
          ...qualification,
          changedPaths,
        }),
      /instruction or eval-harness change lacks repeated-trial improvement evidence/,
    );
  }
  assert.throws(
    () =>
      validateAgentEval(seed, report, expectedChecks, {
        ...qualification,
        changedPaths: authorizedTransition,
        policyBootstrap: false,
      }),
    /instruction or eval-harness change lacks repeated-trial improvement evidence/,
  );
});

test('policy epoch 3 accepts only its closed first-add transition and refuses later reuse', async () => {
  const { validateAgentEval } = await loadQualityModule();
  const inventory = readJson('evals/agent/harness-paths.json');
  const seed = readJson('evals/agent/seed.json');
  const report = readJson('evals/agent/baseline-report.json');
  const authorizedTransition = ['compose.yaml', ...expectedPolicyEpoch3TransitionProtectedChanges];
  const qualification = {
    harnessInventory: inventory,
    parentBaselinePresent: true,
    policyTransition: true,
  };

  assert.doesNotThrow(() =>
    validateAgentEval(seed, report, expectedChecks, {
      ...qualification,
      changedPaths: authorizedTransition,
    }),
  );
  for (const changedPaths of [
    authorizedTransition.filter((changedPath) => changedPath !== 'compose.yaml'),
    authorizedTransition.filter((changedPath) => changedPath !== 'scripts/verify.sh'),
    [...authorizedTransition, 'AGENTS.md'],
    [...authorizedTransition, 'compose.override.yaml'],
    [...authorizedTransition, 'evals/agent/policy-epoch-4.json'],
    [...authorizedTransition, 'evals/agent/policy-anchor.json'],
  ]) {
    assert.throws(
      () =>
        validateAgentEval(seed, report, expectedChecks, {
          ...qualification,
          changedPaths,
        }),
      /instruction or eval-harness change lacks repeated-trial improvement evidence/,
    );
  }
  assert.throws(
    () =>
      validateAgentEval(seed, report, expectedChecks, {
        ...qualification,
        changedPaths: authorizedTransition,
        policyTransition: false,
      }),
    /instruction or eval-harness change lacks repeated-trial improvement evidence/,
  );
  assert.throws(
    () =>
      validateAgentEval(seed, report, expectedChecks, {
        ...qualification,
        changedPaths: authorizedTransition,
        policyBootstrap: true,
      }),
    /agent-eval policy transition evidence is invalid/,
  );
  assert.doesNotThrow(() =>
    validateAgentEval(seed, report, expectedChecks, {
      changedPaths: ['compose.yaml'],
      harnessInventory: inventory,
      parentBaselinePresent: true,
      policyTransition: false,
    }),
  );
});

test('protected directly invoked grader sources remain complete harness inputs', async () => {
  const { instructionHarnessChanges, validateAgentEval } = await loadQualityModule();
  const inventory = readJson('evals/agent/harness-paths.json');
  const seed = readJson('evals/agent/seed.json');
  const report = readJson('evals/agent/baseline-report.json');
  const directGraders = ['apps/web/src/i18n/lazy-catalog-output.ts'];

  for (const directGrader of directGraders) {
    assert.deepEqual(instructionHarnessChanges([directGrader], inventory), [directGrader]);
    assert.throws(
      () =>
        validateAgentEval(seed, report, expectedChecks, {
          changedPaths: [directGrader],
          harnessInventory: inventory,
          parentBaselinePresent: true,
        }),
      /instruction or eval-harness change lacks repeated-trial improvement evidence/,
    );
    const incomplete = {
      ...inventory,
      exact_paths: inventory.exact_paths.filter((entry) => entry !== directGrader),
    };
    assert.throws(
      () => instructionHarnessChanges([], incomplete),
      /agent-eval harness inventory is incomplete/,
    );
  }
});

test('agent-eval compares protected changes from the trusted policy anchor', () => {
  const verifier = read('scripts/verify.sh');
  const harnessLibrary = read('scripts/verify-harness-lib.sh');
  assert.match(verifier, /resolve_trusted_file_anchor[^\n]*evals\/agent\/policy-anchor\.json/);
  assert.match(verifier, /resolve_trusted_file_anchor[^\n]*evals\/agent\/baseline-report\.json/);
  assert.match(verifier, /VALTALLY_EVAL_POLICY_BOOTSTRAP=0/);
  assert.match(verifier, /VALTALLY_EVAL_POLICY_BOOTSTRAP=1/);
  assert.match(verifier, /--env VALTALLY_EVAL_POLICY_BOOTSTRAP/);
  assert.match(harnessLibrary, /git -C "\$repository" diff[\s\S]*--no-ext-diff --no-textconv/);
  assert.match(harnessLibrary, /--name-only -z/);
  assert.doesNotMatch(verifier, /HEAD\^/);
  assert.match(verifier, /--env VALTALLY_EVAL_PARENT_BASELINE_PRESENT/);
  assert.match(verifier, /--env VALTALLY_EVAL_CHANGED_PATHS_ENCODED/);
});
