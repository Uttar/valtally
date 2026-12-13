// Runs only in the local Compose initializer, never on the host or in the server.
import { randomBytes } from 'node:crypto';
import { constants } from 'node:fs';
import { chown, chmod, mkdir, open, rename, stat, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

async function secret(path, databaseExists, uid, gid, prefix = '') {
  let handle;
  try {
    handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (error) {
    // eslint-disable-next-line preserve-caught-error -- Do not retain credential-path diagnostics.
    if (error.code !== 'ENOENT' || databaseExists) throw new Error('local_secrets_unavailable');
    const value = `${prefix}${randomBytes(32).toString('hex')}`;
    await writeFile(path, value, { flag: 'wx', mode: 0o600 });
    await chown(path, uid, gid);
    return value;
  }
  try {
    const metadata = await handle.stat();
    if (!metadata.isFile() || metadata.size > 128 || (metadata.mode & 0o077) !== 0)
      throw new Error('unsafe_local_secret');
    const value = await handle.readFile('utf8');
    if (!(prefix ? /^hex:[a-f0-9]{64}$/ : /^[a-f0-9]{64}$/).test(value))
      throw new Error('invalid_local_secret');
    await handle.chown(uid, gid);
    return value;
  } finally {
    await handle.close();
  }
}

async function environment(directory, values, uid, gid) {
  // Readers only start after successful initialization; replace derived files atomically.
  const temporary = join(directory, `.environment-${randomBytes(8).toString('hex')}`);
  try {
    await writeFile(
      temporary,
      Object.entries(values)
        .map(([key, value]) => `${key}=${value}\n`)
        .join(''),
      { flag: 'wx', mode: 0o600 },
    );
    await chown(temporary, uid, gid);
    await rename(temporary, join(directory, 'environment'));
  } finally {
    await unlink(temporary).catch((error) => {
      if (error.code !== 'ENOENT') throw error;
    });
  }
}

export async function initializeLocal({
  root = '/local-secrets',
  data = '/postgres-data',
  uid = 1000,
  gid = 1000,
} = {}) {
  const postgres = join(root, 'postgres');
  const migration = join(root, 'migration');
  const app = join(root, 'app');
  const initialized = await stat(join(data, 'PG_VERSION')).then(
    () => true,
    (error) => {
      if (error.code === 'ENOENT') return false;
      throw error;
    },
  );
  for (const [directory, owner, group] of [
    [postgres, process.getuid(), process.getgid()],
    [migration, uid, gid],
    [app, uid, gid],
  ]) {
    await mkdir(directory, { recursive: true, mode: 0o700 });
    await chmod(directory, 0o700);
    await chown(directory, owner, group);
  }
  const superuser = await secret(
    join(postgres, 'superuser-password'),
    initialized,
    process.getuid(),
    process.getgid(),
  );
  const migrationPassword = await secret(
    join(postgres, 'migration-password'),
    initialized,
    process.getuid(),
    process.getgid(),
  );
  const runtimePassword = await secret(
    join(postgres, 'runtime-password'),
    initialized,
    process.getuid(),
    process.getgid(),
  );
  await secret(join(app, 'master-key'), initialized, uid, gid, 'hex:');
  await environment(
    postgres,
    {
      POSTGRES_USER: 'valtally_local_admin',
      POSTGRES_PASSWORD: superuser,
      VALTALLY_MIGRATION_DB_PASSWORD: migrationPassword,
      VALTALLY_RUNTIME_DB_PASSWORD: runtimePassword,
    },
    process.getuid(),
    process.getgid(),
  );
  await environment(
    migration,
    {
      VALTALLY_MIGRATION_DATABASE_URL: `postgresql://valtally_migration:${migrationPassword}@postgres:5432/valtally`,
    },
    uid,
    gid,
  );
  await environment(
    app,
    {
      VALTALLY_DATABASE_URL: `postgresql://valtally_runtime:${runtimePassword}@postgres:5432/valtally`,
      VALTALLY_APP_MASTER_KEY_FILE: '/run/valtally-local/master-key',
    },
    uid,
    gid,
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    await initializeLocal();
  } catch {
    process.stderr.write(
      'Local initialization refused: preserve the database and its credential volumes together.\n',
    );
    process.exitCode = 1;
  }
}
