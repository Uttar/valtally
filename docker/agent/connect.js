import { Buffer } from 'node:buffer';
import { spawn } from 'node:child_process';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout, clearTimeout } from 'node:timers';

// Read only in the owner's private interactive terminal, never an agent tool.
export function readToken(input, output) {
  if (!input.isTTY || !output.isTTY) return Promise.reject(new Error('terminal_required'));
  return new Promise((resolveToken, reject) => {
    const bytes = Buffer.alloc(512);
    let length = 0;
    let settled = false;
    const wasRaw = input.isRaw;
    const finish = (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      input.off('data', data);
      input.off('end', cancel);
      input.off('error', cancel);
      process.off('SIGTERM', cancel);
      process.off('SIGHUP', cancel);
      input.setRawMode(Boolean(wasRaw));
      input.pause();
      output.write('\n');
      if (error) reject(new Error('token_input_cancelled'));
      else resolveToken(Buffer.from(bytes.subarray(0, length)));
      bytes.fill(0);
    };
    const cancel = () => finish(true);
    const data = (chunk) => {
      for (const byte of chunk) {
        if (byte === 3 || byte === 4 || byte === 27) return cancel();
        if (byte === 13 || byte === 10) return finish(length === 0);
        if (byte === 127 || byte === 8) {
          if (length > 0) bytes[--length] = 0;
        } else if (byte < 33 || byte > 126 || length === bytes.length) return cancel();
        else bytes[length++] = byte;
      }
    };
    const timer = setTimeout(cancel, 300_000);
    input.setRawMode(true);
    input.on('data', data);
    input.once('end', cancel);
    input.once('error', cancel);
    process.once('SIGTERM', cancel);
    process.once('SIGHUP', cancel);
    output.write('Valtally API token (hidden; paste then Enter): ');
    input.resume();
  });
}

export function connectionArguments(args) {
  const allowed = new Set(['--space-id', '--sources', '--source-profile']);
  const seen = new Set();
  if (args.length % 2 !== 0) throw new Error('invalid_arguments');
  for (let index = 0; index < args.length; index += 2) {
    const name = args[index];
    const value = args[index + 1];
    if (!allowed.has(name) || seen.has(name) || !value) throw new Error('invalid_arguments');
    seen.add(name);
    if (name === '--space-id' && !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value))
      throw new Error('invalid_space_id');
    const selected = name === '--sources' ? JSON.parse(value) : [value];
    if (
      name !== '--space-id' &&
      (!Array.isArray(selected) ||
        selected.some(
          (path) =>
            typeof path !== 'string' ||
            !path.startsWith('/sources/') ||
            path.split('/').some((part) => part === '.' || part === '..'),
        ))
    )
      throw new Error('invalid_source_selection');
  }
  if (!seen.has('--space-id')) throw new Error('space_id_required');
  return [
    'serve',
    '--base-url',
    'http://app:8080',
    '--socket',
    '/run/valtally-agent/helper.sock',
    '--token-fd',
    '3',
    ...args,
  ];
}

async function main() {
  const args = connectionArguments(process.argv.slice(2));
  const token = await readToken(process.stdin, process.stdout);
  const child = spawn(process.execPath, ['/opt/valtally/scripts/helper.ts', ...args], {
    stdio: ['ignore', 'inherit', 'inherit', 'pipe'],
  });
  const interrupt = () => child.kill('SIGTERM');
  process.on('SIGINT', interrupt);
  process.on('SIGTERM', interrupt);
  process.on('SIGHUP', interrupt);
  try {
    await new Promise((resolveChild, reject) => {
      child.once('error', reject);
      child.stdio[3].on('error', () => {
        token.fill(0);
      });
      child.stdio[3].end(token, () => token.fill(0));
      child.once('exit', (code) => {
        process.exitCode = code ?? 1;
        resolveChild();
      });
    });
  } finally {
    token.fill(0);
    process.off('SIGINT', interrupt);
    process.off('SIGTERM', interrupt);
    process.off('SIGHUP', interrupt);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main().catch(() => {
    process.stderr.write(
      'Connection failed. Use a private terminal, a space UUID and selected /sources paths. No token was saved.\n',
    );
    process.exitCode = 1;
  });
}
