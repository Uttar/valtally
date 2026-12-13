#!/usr/bin/env node
// A data-only artifact: no archive paths, executable installer payloads or dependencies.
import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { mkdir, open, readFile, realpath, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, normalize } from 'node:path';
import { fileURLToPath, pathToFileURL, URL } from 'node:url';

const VERSION = '1.0.0';
const FILES = [
  'SKILL.md',
  'references/commands.md',
  'references/deployment.md',
  'references/migration.md',
  'references/import-runner.md',
  'references/mcp.md',
  'references/source-assessment.md',
  'scripts/easyfinance-limits.ts',
  'scripts/easyfinance.ts',
  'scripts/helper.ts',
  'scripts/http.ts',
  'scripts/io.ts',
  'scripts/protocol.ts',
  'scripts/receipts.ts',
  'scripts/validators.js',
  'scripts/migration.ts',
  'scripts/import-runner.ts',
  'scripts/import-bridge.js',
  'scripts/import-data.ts',
  'scripts/problem-details.ts',
  'scripts/structure.ts',
];
FILES.sort();
const hash = (content) => createHash('sha256').update(content).digest('hex');
const requireValid = (condition) => {
  if (!condition) throw new Error('invalid_runtime_artifact');
};

export function validateArtifact(artifact) {
  requireValid(artifact?.name === 'valtally' && artifact.version === VERSION);
  requireValid(artifact.format === 1 && artifact.node === '24' && artifact.platform === 'linux');
  requireValid(JSON.stringify(Object.keys(artifact.files ?? {}).sort()) === JSON.stringify(FILES));
  for (const name of FILES) {
    const file = artifact.files[name];
    requireValid(typeof file?.content === 'string' && Buffer.byteLength(file.content) < 512_000);
    requireValid(file.sha256 === hash(file.content));
    if (name.endsWith('.md')) {
      for (const match of file.content.matchAll(/\]\(([^)]+)\)/g)) {
        const [target, fragment, ...extra] = match[1].split('#');
        requireValid(
          extra.length === 0 && (fragment === undefined || /^[a-z0-9-]+$/.test(fragment)),
        );
        requireValid(
          !isAbsolute(target) &&
            !target.includes('..') &&
            FILES.includes(join(dirname(name), target)),
        );
      }
    } else {
      for (const match of file.content.matchAll(/(?:from\s+|import\s*\()['"]([^'"]+)['"]/g)) {
        requireValid(
          match[1].startsWith('node:') ||
            [
              './easyfinance.ts',
              './easyfinance-limits.ts',
              './migration.ts',
              './import-data.ts',
              './problem-details.ts',
              './structure.ts',
              './http.ts',
              './io.ts',
              './protocol.ts',
              './receipts.ts',
              './validators.js',
            ].includes(match[1]),
        );
      }
    }
  }
  const skill = artifact.files['SKILL.md'].content;
  const front = /^---\nname: valtally\ndescription: (Use when [^\n]{1,1015})\n---\n/.exec(skill);
  requireValid(front !== null);
  requireValid(
    skill.includes('](scripts/helper.ts)') && skill.includes('](references/commands.md)'),
  );
  return artifact;
}

export async function buildArtifact() {
  const root = fileURLToPath(new URL('../apps/agent/', import.meta.url));
  const files = {};
  for (const name of FILES) {
    // Canonical documentation lives outside the compiled server source tree.
    const source = join(root, name.endsWith('.md') ? '.agent/valtally' : 'src/valtally', name);
    const content = await readFile(source, 'utf8');
    files[name] = { sha256: hash(content), content };
  }
  return validateArtifact({
    format: 1,
    name: 'valtally',
    version: VERSION,
    node: '24',
    platform: 'linux',
    files,
  });
}

async function openDirectory(path) {
  return open(path, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
}

async function requireSafeAncestor(directory) {
  const stat = await directory.stat();
  // Later execution uses the installed pathname. Every component must remain
  // controlled by this user or root, not merely pinned during installation.
  // Sticky shared directories (for example /tmp) protect our owned children
  // from replacement by other writers; each child's owner is checked in turn.
  requireValid(stat.uid === 0 || stat.uid === process.getuid());
  requireValid((stat.mode & 0o022) === 0 || (stat.mode & 0o1000) !== 0);
}

export async function installArtifact(artifact, skillsDirectory) {
  validateArtifact(artifact);
  requireValid(
    process.platform === 'linux' &&
      isAbsolute(skillsDirectory) &&
      normalize(skillsDirectory) === skillsDirectory,
  );
  const handles = [];
  try {
    let parent = await openDirectory('/');
    handles.push(parent);
    await requireSafeAncestor(parent);
    // Pin each component: renames cannot redirect subsequent writes and no
    // symbolic link is followed, including in ancestors of the user directory.
    for (const part of skillsDirectory.split('/').filter(Boolean)) {
      parent = await openDirectory(`/proc/self/fd/${parent.fd}/${part}`);
      handles.push(parent);
      await requireSafeAncestor(parent);
    }
    const stat = await parent.stat();
    requireValid(stat.uid === process.getuid() && (stat.mode & 0o022) === 0);
    const destination = `/proc/self/fd/${parent.fd}/valtally`;
    await mkdir(destination, { mode: 0o700 }); // Exclusive; existing installs are never replaced.
    const installed = await openDirectory(destination);
    handles.push(installed);
    const base = `/proc/self/fd/${installed.fd}`;
    for (const directory of ['references', 'scripts'])
      await mkdir(`${base}/${directory}`, { mode: 0o700 });
    const directories = new Map([['.', installed]]);
    for (const directory of ['references', 'scripts']) {
      const handle = await openDirectory(`${base}/${directory}`);
      handles.push(handle);
      directories.set(directory, handle);
    }
    for (const name of FILES) {
      const directory = directories.get(dirname(name));
      const leaf = name.slice(name.lastIndexOf('/') + 1);
      const file = await open(
        `/proc/self/fd/${directory.fd}/${leaf}`,
        constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
        0o600,
      );
      try {
        await file.writeFile(artifact.files[name].content);
      } finally {
        await file.close();
      }
    }
    await writeFile(
      `${base}/manifest.json`,
      JSON.stringify(
        {
          format: artifact.format,
          name: artifact.name,
          version: artifact.version,
          node: artifact.node,
          platform: artifact.platform,
          files: Object.fromEntries(FILES.map((name) => [name, artifact.files[name].sha256])),
        },
        null,
        2,
      ) + '\n',
      { flag: 'wx', mode: 0o600 },
    );
  } finally {
    await Promise.all(handles.map((handle) => handle.close()));
  }
}

async function main() {
  requireValid(process.versions.node.split('.')[0] === '24' && process.platform === 'linux');
  const [command, path, directory, ...extra] = process.argv.slice(2);
  requireValid(extra.length === 0);
  if (command === 'build' && path && !directory) {
    await writeFile(path, JSON.stringify(await buildArtifact()) + '\n', {
      flag: 'wx',
      mode: 0o600,
    });
  } else if (command === 'install' && path && directory) {
    const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    let text;
    try {
      const stat = await file.stat();
      requireValid(stat.isFile() && stat.size <= 2_000_000);
      text = await file.readFile('utf8');
    } finally {
      await file.close();
    }
    await installArtifact(JSON.parse(text), directory);
  } else throw new Error('invalid_command');
  process.stdout.write(JSON.stringify({ ok: true, name: 'valtally', version: VERSION }) + '\n');
}

if (process.argv[1] && import.meta.url === pathToFileURL(await realpath(process.argv[1])).href) {
  await main().catch(() => {
    // Do not print paths, artifact text, parser errors or runtime stack traces.
    process.stdout.write('{"ok":false,"code":"runtime_package_failed"}\n');
    process.exitCode = 1;
  });
}
