import { lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const marker = '.valtally-atlas-output';
const ownership = 'Valtally generated architecture output v1\n';
const outputs = ['docs/architecture/.generated', 'dist/architecture'];

function rejectSymlinks(path) {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (!stat) return;
  if (stat.isSymbolicLink()) throw new Error(`Refusing symlink in atlas output: ${path}`);
  if (stat.isDirectory()) {
    for (const entry of readdirSync(path)) rejectSymlinks(join(path, entry));
  } else if (!stat.isFile()) {
    throw new Error(`Refusing special file in atlas output: ${path}`);
  }
}

export function resetAtlasOutputs(root) {
  // Preflight both targets before removing anything. Never adopt an existing
  // unmarked directory or follow a symlink at any level of either output path.
  for (const relative of outputs) {
    let path = root;
    for (const part of relative.split('/')) {
      path = join(path, part);
      const stat = lstatSync(path, { throwIfNoEntry: false });
      if (stat?.isSymbolicLink()) throw new Error(`Refusing symlink in atlas output: ${path}`);
      if (stat && !stat.isDirectory())
        throw new Error(`Refusing non-directory atlas output: ${path}`);
    }
    const target = join(root, relative);
    rejectSymlinks(target);
    if (lstatSync(target, { throwIfNoEntry: false })) {
      const markerPath = join(target, marker);
      if (
        !lstatSync(markerPath, { throwIfNoEntry: false }) ||
        readFileSync(markerPath, 'utf8') !== ownership
      ) {
        throw new Error(`Refusing unowned atlas output: ${target}`);
      }
    }
  }
  for (const relative of outputs) {
    const target = join(root, relative);
    rmSync(target, { recursive: true, force: true });
    mkdirSync(target, { recursive: true });
    writeFileSync(join(target, marker), ownership);
  }
}
