#!/usr/bin/env bash
# Internal smoke worker; invoke through scripts/verify.sh for the global deadline.
set -Eeuo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
SECONDS=0
[[ "$(node --version)" == v24.* ]] || {
  printf 'verify: smoke requires Node.js 24; prepare the workspace first\n' >&2
  exit 1
}
for dependency in node_modules/typescript/bin/tsc node_modules/vitest/vitest.mjs; do
  [[ -f "$dependency" ]] || {
    printf 'verify: dependencies missing; run pnpm install --frozen-lockfile first\n' >&2
    exit 1
  }
done
printf '== smoke: selection and deadline regressions ==\n'
bash scripts/verify-selection.test.sh
node --test scripts/verify-smoke.test.js
node --test --test-reporter=dot \
  --test-name-pattern='^(task verification defaults|the single entry point|the versioned gate inventory|automatic CI)' \
  scripts/verify-delivery-quality.test.js
printf '== smoke: TypeScript (root, server, agent, web) ==\n'
for project in tsconfig.json apps/server/tsconfig.json apps/agent/tsconfig.json apps/web/tsconfig.json; do
  node node_modules/typescript/bin/tsc --noEmit -p "$project"
done
printf '== smoke: HTTP boot, exact finance, import and UI primitives ==\n'
node node_modules/vitest/vitest.mjs run --project smoke
printf '== smoke: PASS (%ss; limit 120s) ==\n' "$SECONDS"
