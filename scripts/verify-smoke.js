import { spawn } from 'node:child_process';
import { error as diagnostic } from 'node:console';
import { clearTimeout, setTimeout } from 'node:timers';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const SMOKE_TIMEOUT_MS = 120_000;
export const GITHUB_CI_TIMEOUT_MS = 30_000;

// One process group per run; the deadline covers every stage and its workers.
// No timeout utility dependency (some hosts ship incompatible implementations).
export function runSmoke({
  cwd,
  scope = 'smoke',
  timeoutMs = scope === 'github-ci' ? GITHUB_CI_TIMEOUT_MS : SMOKE_TIMEOUT_MS,
  graceMs = 2_000,
  env = process.env,
}) {
  if (scope !== 'smoke' && scope !== 'github-ci') {
    diagnostic('verify: unknown bounded verification profile');
    return Promise.resolve(2);
  }
  return new Promise((resolveStatus) => {
    const worker =
      scope === 'github-ci' ? 'scripts/verify-github-ci.sh' : 'scripts/verify-smoke.sh';
    const child = spawn('bash', [worker], {
      cwd,
      env,
      stdio: 'inherit',
      detached: true,
    });
    let stopping;
    const signalGroup = (signal) => {
      if (child.pid === undefined) return;
      try {
        process.kill(-child.pid, signal);
      } catch (error) {
        if (error.code !== 'ESRCH') throw error;
      }
    };
    const finish = (status) => {
      clearTimeout(deadline);
      clearTimeout(hardStop);
      process.off('SIGINT', interrupt);
      process.off('SIGTERM', terminate);
      signalGroup('SIGKILL');
      resolveStatus(status);
    };
    const stop = (status) => {
      stopping = status;
      signalGroup('SIGTERM');
    };
    const interrupt = () => {
      stop(130);
      finish(130);
    };
    const terminate = () => {
      stop(143);
      finish(143);
    };
    process.once('SIGINT', interrupt);
    process.once('SIGTERM', terminate);
    const deadline = setTimeout(() => {
      diagnostic(`verify: ${scope} exceeded its time budget (${timeoutMs / 1000} seconds maximum)`);
      stop(124);
    }, timeoutMs - graceMs);
    const hardStop = setTimeout(() => {
      finish(stopping ?? 124);
    }, timeoutMs);
    child.once('error', () => {
      diagnostic(`verify: could not start ${scope} worker`);
      finish(1);
    });
    child.once('exit', (status, signal) => {
      // Keep the hard-stop timer after TERM: descendants may outlive the shell.
      if (stopping === undefined) finish(status ?? (signal === 'SIGINT' ? 130 : 1));
    });
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await runSmoke({
    cwd: fileURLToPath(new URL('../', import.meta.url)),
    scope: process.argv[2] ?? 'smoke',
  });
}
