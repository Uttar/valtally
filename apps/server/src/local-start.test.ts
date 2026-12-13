import { mkdtemp, mkdir, readFile, rm, stat, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { parseEnv } from 'node:util';
import { afterEach, expect, it } from 'vitest';

const { initializeLocal } = (await import(
  new URL('../../../docker/local/initialize.js', import.meta.url).href
)) as {
  initializeLocal(
    this: void,
    options: { root: string; data: string; uid: number; gid: number },
  ): Promise<void>;
};
const directories: string[] = [];
afterEach(async () => {
  await Promise.all(
    directories.splice(0).map((path) => rm(path, { recursive: true, force: true })),
  );
});
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'valtally-local-start-'));
  directories.push(root);
  const options = {
    root,
    data: join(root, 'data'),
    uid: process.getuid!(),
    gid: process.getgid!(),
  };
  await mkdir(options.data);
  return options;
}

it('generates private, separated credentials and retains identical keys on restart', async () => {
  const options = await fixture();
  await initializeLocal(options);
  const postgres = parseEnv(await readFile(join(options.root, 'postgres/environment'), 'utf8'));
  const app = parseEnv(await readFile(join(options.root, 'app/environment'), 'utf8'));
  const migration = parseEnv(await readFile(join(options.root, 'migration/environment'), 'utf8'));
  const master = await readFile(join(options.root, 'app/master-key'), 'utf8');
  expect(
    new Set([
      postgres['POSTGRES_PASSWORD'],
      postgres['VALTALLY_MIGRATION_DB_PASSWORD'],
      postgres['VALTALLY_RUNTIME_DB_PASSWORD'],
      master.replace('hex:', ''),
    ]).size,
  ).toBe(4);
  expect(Object.keys(app).sort()).toEqual([
    'VALTALLY_APP_MASTER_KEY_FILE',
    'VALTALLY_DATABASE_URL',
  ]);
  expect(Object.keys(migration)).toEqual(['VALTALLY_MIGRATION_DATABASE_URL']);
  expect(app['VALTALLY_DATABASE_URL']).toContain(`:${postgres['VALTALLY_RUNTIME_DB_PASSWORD']}@`);
  expect(migration['VALTALLY_MIGRATION_DATABASE_URL']).toContain(
    `:${postgres['VALTALLY_MIGRATION_DB_PASSWORD']}@`,
  );
  await writeFile(join(options.data, 'PG_VERSION'), '17');
  await initializeLocal(options);
  expect(await readFile(join(options.root, 'app/master-key'), 'utf8')).toBe(master);
  expect(parseEnv(await readFile(join(options.root, 'postgres/environment'), 'utf8'))).toEqual(
    postgres,
  );
  for (const file of [
    'postgres/environment',
    'migration/environment',
    'app/environment',
    'app/master-key',
  ])
    expect((await stat(join(options.root, file))).mode & 0o777).toBe(0o600);
});

it.each(['postgres/runtime-password', 'app/master-key'])(
  'refuses a missing %s once the database exists',
  async (file) => {
    const options = await fixture();
    await initializeLocal(options);
    await writeFile(join(options.data, 'PG_VERSION'), '17');
    await unlink(join(options.root, file));
    await expect(initializeLocal(options)).rejects.toThrow('local_secrets_unavailable');
    await expect(stat(join(options.root, file))).rejects.toMatchObject({ code: 'ENOENT' });
  },
);
