import { randomBytes } from 'node:crypto';
import { execFile } from 'node:child_process';
import { constants } from 'node:fs';
import { chmod, mkdtemp, open, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

import { afterEach, describe, expect, it } from 'vitest';

import {
  ConfigurationError,
  loadAppMasterKey,
  type AppMasterKeySource,
  type ConfigIssue,
} from './config.js';

const workspaces: string[] = [];
const execFileAsync = promisify(execFile);

afterEach(async () => {
  await Promise.all(workspaces.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

function environment(representation: string): AppMasterKeySource {
  return { kind: 'environment', representation };
}

async function protectedKeyFile(contents: string): Promise<string> {
  const workspace = await mkdtemp(join(tmpdir(), 'valtally-master-key-'));
  workspaces.push(workspace);
  const path = join(workspace, 'key');
  await writeFile(path, contents, { encoding: 'utf8', mode: 0o600 });
  return path;
}

function issueOf(error: unknown) {
  return (error as ConfigurationError).issues;
}

async function loadFailure(source: AppMasterKeySource): Promise<{
  readonly rejected: boolean;
  readonly issues: readonly ConfigIssue[];
}> {
  try {
    const material = await loadAppMasterKey(source);
    material.fill(0);
    return { rejected: false, issues: [] };
  } catch (error) {
    return {
      rejected: true,
      issues:
        error instanceof ConfigurationError
          ? error.issues.map(({ variable, code }) => ({ variable, code }))
          : [],
    };
  }
}

describe('loadAppMasterKey', () => {
  it.each([
    ['base64url', (material: Buffer) => `base64url:${material.toString('base64url')}`],
    ['hex', (material: Buffer) => `hex:${material.toString('hex')}`],
  ])('accepts an unambiguous %s representation with 256 bits', async (_label, represent) => {
    const material = randomBytes(32);

    const loaded = await loadAppMasterKey(environment(represent(material)));

    expect(loaded.equals(material)).toBe(true);
  });

  it('loads a protected regular file and permits one trailing newline', async () => {
    const material = randomBytes(32);
    const path = await protectedKeyFile(`base64url:${material.toString('base64url')}\n`);

    const loaded = await loadAppMasterKey({ kind: 'file', path });

    expect(loaded.equals(material)).toBe(true);
  });

  it.each([
    { label: 'empty', makeRepresentation: () => '' },
    { label: 'blank', makeRepresentation: () => ' ' },
    { label: 'empty base64url payload', makeRepresentation: () => 'base64url:' },
    {
      label: 'short base64url payload',
      makeRepresentation: () => `base64url:${randomBytes(31).toString('base64url')}`,
    },
    {
      label: 'non-canonical base64url payload',
      makeRepresentation: () => `base64url:${randomBytes(32).toString('base64')}=`,
    },
    {
      label: 'short hex payload',
      makeRepresentation: () => `hex:${randomBytes(31).toString('hex')}`,
    },
    {
      label: 'odd-length hex payload',
      makeRepresentation: () => `hex:${randomBytes(32).toString('hex')}0`,
    },
    { label: 'non-hex payload', makeRepresentation: () => `hex:${'g'.repeat(64)}` },
    {
      label: 'missing encoding prefix',
      makeRepresentation: () => randomBytes(32).toString('base64url'),
    },
  ])('rejects a malformed or short representation: $label', async ({ makeRepresentation }) => {
    const representation = makeRepresentation();
    try {
      await loadAppMasterKey(environment(representation));
      expect.unreachable('invalid master key material must fail closed');
    } catch (error) {
      expect(issueOf(error)).toEqual([
        { variable: 'VALTALLY_APP_MASTER_KEY', code: 'invalid_key' },
      ]);
      if (representation !== '') {
        expect(JSON.stringify(error).includes(representation)).toBe(false);
      }
    }
  });

  it('rejects a file readable by group or other users', async () => {
    const path = await protectedKeyFile(`hex:${randomBytes(32).toString('hex')}`);
    await chmod(path, 0o644);

    const failure = await loadFailure({ kind: 'file', path });
    expect(failure.rejected, 'unsafe app master key file was accepted').toBe(true);
    expect(failure.issues).toEqual([
      { variable: 'VALTALLY_APP_MASTER_KEY_FILE', code: 'unsafe_file' },
    ]);
  });

  it('rejects a symbolic-link key file', async () => {
    const target = await protectedKeyFile(`hex:${randomBytes(32).toString('hex')}`);
    const path = join(target, '..', 'linked-key');
    await symlink(target, path);

    const failure = await loadFailure({ kind: 'file', path });
    expect(failure.rejected, 'symbolic-link app master key file was accepted').toBe(true);
    expect(failure.issues).toEqual([
      { variable: 'VALTALLY_APP_MASTER_KEY_FILE', code: 'unsafe_file' },
    ]);
  });

  it('rejects a FIFO without blocking before file-type validation', async () => {
    const workspace = await mkdtemp(join(tmpdir(), 'valtally-master-key-'));
    workspaces.push(workspace);
    const path = join(workspace, 'key-pipe');
    await execFileAsync('mkfifo', [path]);

    const pending = loadAppMasterKey({ kind: 'file', path }).then(
      () => ({ kind: 'accepted' as const }),
      (error: unknown) => ({ kind: 'rejected' as const, issues: issueOf(error) }),
    );
    const first = await Promise.race([
      pending,
      new Promise<{ kind: 'blocked' }>((resolve) => {
        setTimeout(() => resolve({ kind: 'blocked' }), 100);
      }),
    ]);

    if (first.kind === 'blocked') {
      const writer = await open(path, constants.O_WRONLY | constants.O_NONBLOCK);
      await writer.close();
      await pending;
    }
    expect(first).toEqual({
      kind: 'rejected',
      issues: [{ variable: 'VALTALLY_APP_MASTER_KEY_FILE', code: 'unsafe_file' }],
    });
  });

  it('reports an unreadable path by variable and code without echoing the path', async () => {
    const marker = randomBytes(12).toString('hex');
    const path = `/not-present/${marker}`;

    try {
      await loadAppMasterKey({ kind: 'file', path });
      expect.unreachable('an unreadable key file must fail closed');
    } catch (error) {
      expect(issueOf(error)).toEqual([
        { variable: 'VALTALLY_APP_MASTER_KEY_FILE', code: 'unreadable' },
      ]);
      const markerExposed = JSON.stringify(error).includes(marker);
      expect(markerExposed, 'app master key file diagnostics exposed a path marker').toBe(false);
    }
  });
});
