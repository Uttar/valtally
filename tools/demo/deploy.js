import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path';
import { fileURLToPath, pathToFileURL, URL } from 'node:url';
export const demoDirectory = fileURLToPath(new URL('./', import.meta.url));

export function deploymentEnvironment(parent, configuration) {
  return {
    ...Object.fromEntries(
      Object.entries(parent).filter(
        ([key]) => !/^(VALTALLY_|COMPOSE_|DOCKER_HOST$|DOCKER_CONTEXT$)/.test(key),
      ),
    ),
    ...configuration,
  };
}

export function outsideCheckout(root, state) {
  const path = relative(root, state);
  return path === '..' || path.startsWith(`..${sep}`);
}

export function deploy(statePath, image) {
  if (!isAbsolute(statePath) || !/^[a-zA-Z0-9][a-zA-Z0-9._/:@-]+$/.test(image))
    throw new Error('invalid deployment arguments');
  const root = fileURLToPath(new URL('../../', import.meta.url));
  const state = join(realpathSync(dirname(statePath)), basename(statePath));
  if (!outsideCheckout(root, state) || existsSync(state))
    throw new Error('state must be a new directory outside the checkout');
  const configuration = {
    VALTALLY_IMAGE: image,
    VALTALLY_POSTGRES_SUPERUSER: 'synthetic_admin',
    VALTALLY_POSTGRES_SUPERUSER_PASSWORD: randomBytes(24).toString('hex'),
    VALTALLY_MIGRATION_DB_PASSWORD: randomBytes(24).toString('hex'),
    VALTALLY_RUNTIME_DB_PASSWORD: randomBytes(24).toString('hex'),
    VALTALLY_APP_MASTER_KEY: `hex:${randomBytes(32).toString('hex')}`,
    VALTALLY_HTTP_PUBLISH: '127.0.0.1:0',
    VALTALLY_TRUSTED_PROXIES: '',
    VALTALLY_SETUP_SECRET_PATH: '/run/valtally/setup-secret',
  };
  const env = deploymentEnvironment(process.env, configuration);
  const docker = ['--context', 'default'];
  function command(args) {
    return execFileSync('docker', [...docker, ...args], {
      cwd: root,
      env,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      maxBuffer: 8 * 1024 * 1024,
    }).trim();
  }
  if (
    !command([
      'context',
      'inspect',
      'default',
      '--format',
      '{{.Endpoints.docker.Host}}',
    ]).startsWith('unix://')
  ) {
    throw new Error('demo deployment requires a local Unix-socket Docker context');
  }
  const imageId = command(['image', 'inspect', image, '--format', '{{.Id}}']);
  // Resolve the supplied tag once so application, migration and seed runner use one artifact.
  configuration.VALTALLY_IMAGE = imageId;
  env.VALTALLY_IMAGE = imageId;
  process.umask(0o077);
  mkdirSync(state, { mode: 0o700 });
  const project = `valtally-synthetic-${randomBytes(6).toString('hex')}`;
  const envPath = join(state, 'runtime.env');
  writeFileSync(
    envPath,
    Object.entries(configuration)
      .map(([key, value]) => `${key}=${value}\n`)
      .join(''),
    { mode: 0o600, flag: 'wx' },
  );
  const metadata = { project, compose: join(root, 'compose.configured.yaml'), image: imageId };
  const record = () =>
    writeFileSync(join(state, 'deployment.json'), `${JSON.stringify(metadata, null, 2)}\n`, {
      mode: 0o600,
    });
  record();
  const compose = [
    'compose',
    '--project-name',
    project,
    '--env-file',
    envPath,
    '--file',
    metadata.compose,
  ];
  command([
    ...compose,
    'up',
    '--detach',
    '--no-build',
    '--pull',
    'never',
    '--wait',
    '--wait-timeout',
    '120',
    'app',
  ]);
  const published = command([...compose, 'port', 'app', '8080']);
  if (!/^127\.0\.0\.1:[1-9][0-9]*$/.test(published)) throw new Error('unexpected demo publication');
  const origin = `http://${published}`;
  const container = command([...compose, 'ps', '--quiet', 'app']);
  const setupPath = join(state, 'setup-secret');
  command(['cp', `${container}:/run/valtally/setup-secret`, setupPath]);
  const credentials = { username: 'demo-alex', password: randomBytes(24).toString('hex') };
  writeFileSync(
    join(state, 'login.json'),
    `${JSON.stringify({ origin, ...credentials }, null, 2)}\n`,
    { mode: 0o600, flag: 'wx' },
  );
  const seedPath = join(state, 'seed.json');
  writeFileSync(
    seedPath,
    JSON.stringify({ origin, ...credentials, setupSecret: readFileSync(setupPath, 'utf8').trim() }),
    { mode: 0o600, flag: 'wx' },
  );
  try {
    command([
      'run',
      '--rm',
      '--pull',
      'never',
      '--network',
      'host',
      '--entrypoint',
      'node',
      '--user',
      `${process.getuid()}:${process.getgid()}`,
      '--mount',
      `type=bind,src=${demoDirectory},dst=/demo,readonly`,
      '--mount',
      `type=bind,src=${state},dst=/state`,
      imageId,
      '/demo/seed.js',
      '/state/seed.json',
      '/state/result.json',
    ]);
  } catch (error) {
    // The seed CLI emits only a fixed code, numeric HTTP status and source location.
    try {
      const failure = JSON.parse(String(error.stderr).trim());
      if (
        failure.code === 'seed_failed' &&
        /^seed\.js:[0-9]+:[0-9]+$/.test(failure.location) &&
        (failure.status === null || Number.isInteger(failure.status))
      ) {
        writeFileSync(
          join(state, 'failure.json'),
          JSON.stringify({
            code: failure.code,
            location: failure.location,
            status: failure.status,
          }),
          { mode: 0o600 },
        );
      }
    } catch {
      /* Unrecognized diagnostics are intentionally not persisted. */
    }
    throw new Error('demo seeding failed', { cause: error });
  } finally {
    unlinkSync(seedPath);
    unlinkSync(setupPath);
  }
  metadata.origin = origin;
  record();
  return { origin, state_directory: state, operations: 25000 };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    if (process.argv.length !== 4)
      throw new Error('expected new private state directory and image');
    process.stdout.write(`${JSON.stringify(deploy(process.argv[2], process.argv[3]))}\n`);
  } catch {
    process.stderr.write(
      'Demo creation failed. Created resources are retained for diagnosis; no reset was performed.\n',
    );
    process.exitCode = 1;
  }
}
