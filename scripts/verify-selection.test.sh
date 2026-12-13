#!/usr/bin/env bash
# No Docker or history: task selection must never escalate to extended checks.
set -Eeuo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "$SCRIPT_DIR/verify-harness-lib.sh"
CHECKS=(smoke github-ci format lint typecheck unit contract i18n architecture integration browser compose supply-chain metrics agent-eval reproducible clean-tree)
PRODUCT='format lint typecheck unit contract i18n architecture integration browser compose supply-chain reproducible clean-tree'
expect_selection() {
  local expected="$1"
  shift
  select_verification_checks /nonexistent-repository "$@"
  [[ "${VERIFY_SELECTED_CHECKS[*]}" == "$expected" ]] || {
    printf 'selection mismatch: expected %s, got %s\n' "$expected" "${VERIFY_SELECTED_CHECKS[*]}" >&2
    exit 1
  }
}
expect_selection smoke
expect_selection smoke smoke
expect_selection github-ci github-ci
expect_selection smoke --since main
expect_selection smoke --since missing-reference
expect_selection smoke --since ''
expect_selection "$PRODUCT" --full
expect_selection 'unit contract' unit contract
expect_selection 'metrics agent-eval' metrics agent-eval
for arguments in 'unknown' '--since' '--since main unit' '--full unit' 'smoke unit' 'unit smoke' 'github-ci smoke' 'smoke github-ci' 'github-ci unit' 'unit github-ci'; do
  read -ra words <<<"$arguments"
  if select_verification_checks /nonexistent-repository "${words[@]}" >/dev/null 2>&1; then
    printf 'invalid selection accepted: %s\n' "$arguments" >&2
    exit 1
  fi
done
[[ "$(bash "$SCRIPT_DIR/verify.sh" --list)" == smoke ]]
[[ "$(bash "$SCRIPT_DIR/verify.sh" --list github-ci)" == github-ci ]]
[[ "$(bash "$SCRIPT_DIR/verify.sh" --list --since missing-reference)" == smoke ]]
listed="$(bash "$SCRIPT_DIR/verify.sh" --list --full)"
[[ "${listed//$'\n'/ }" == "$PRODUCT" ]]
printf 'verification selection: PASS\n'
