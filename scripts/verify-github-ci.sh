#!/usr/bin/env bash
# Internal CI worker; use scripts/verify.sh github-ci for the global deadline.
set -Eeuo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
SECONDS=0
[[ "$(node --version)" == v24.* ]] || {
  printf 'verify: github-ci requires Node.js 24; prepare the workspace first\n' >&2
  exit 1
}
[[ -f node_modules/vitest/vitest.mjs ]] || {
  printf 'verify: dependencies missing; run pnpm install --frozen-lockfile first\n' >&2
  exit 1
}
printf '== github-ci: profile selection and failure/deadline regressions ==\n'
bash scripts/verify-selection.test.sh
node --test scripts/verify-smoke.test.js
node --test --test-reporter=dot \
  --test-name-pattern='^(task verification defaults|the single entry point|the versioned gate inventory|automatic CI)' \
  scripts/verify-delivery-quality.test.js
printf '== github-ci: fast finance, scope, import and precondition primitives ==\n'
node node_modules/vitest/vitest.mjs run --project github-ci
printf '== github-ci: PASS (%ss; limit 30s) ==\n' "$SECONDS"
