#!/usr/bin/env bash
#
# The single versioned verification entry point for this repository.
#
# Agents and CI invoke this script and nothing else; later slices register their
# checks by adding a `check_<name>` function and listing it in CHECKS.
#
# Smoke uses a prepared local Node.js 24 workspace. Extended checks use the
# pinned toolchain stage of docker/Dockerfile, driven from the host; no container
# is given access to the Docker socket.
#
# Usage:
#   scripts/verify.sh                   run smoke (hard limit: 120 seconds)
#   scripts/verify.sh github-ci         run minimal GitHub CI (hard limit: 30 seconds)
#   scripts/verify.sh --since <revision> run smoke (legacy selection syntax)
#   scripts/verify.sh --full            run all extended product checks
#   scripts/verify.sh <check>...         run only the named checks
#   scripts/verify.sh --list [selection] print selected checks without Docker

set -Eeuo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO_ROOT"
# shellcheck source=scripts/verify-harness-lib.sh
source "$REPO_ROOT/scripts/verify-harness-lib.sh"

CHECKS=(smoke github-ci format lint typecheck unit contract i18n architecture integration browser compose supply-chain metrics agent-eval reproducible clean-tree)

# Selection inspection must not build images, allocate resources or require Docker.
if [[ "${1-}" == --list ]]; then
  shift
  select_verification_checks "$REPO_ROOT" "$@" || exit $?
  printf '%s\n' "${VERIFY_SELECTED_CHECKS[@]}"
  exit 0
fi

# Exit before any Docker identity, cleanup trap, source capsule or image setup.
# The Node supervisor applies the selected profile's process-group deadline.
if [[ "${1-}" != -h && "${1-}" != --help ]]; then
  select_verification_checks "$REPO_ROOT" "$@" || exit $?
  if [[ "${VERIFY_SELECTED_CHECKS[*]}" == smoke || "${VERIFY_SELECTED_CHECKS[*]}" == github-ci ]]; then
    exec node "$REPO_ROOT/scripts/verify-smoke.js" "${VERIFY_SELECTED_CHECKS[0]}"
  fi
fi

# The caller supplies human attribution, never a Docker identity. Every invocation adds
# an unpredictable nonce before it claims a project, tag, or standalone container.
initialize_invocation_identity "${VALTALLY_VERIFY_RUN_ID:-local-$$}" || exit $?
RUN_ID="$VERIFY_INVOCATION_ID"
TOOLCHAIN_IMAGE="$VERIFY_TOOLCHAIN_IMAGE"
BROWSER_IMAGE="$VERIFY_BROWSER_IMAGE"
SCANNER_IMAGE="$VERIFY_SCANNER_IMAGE"
INTEGRATION_PROJECT="$VERIFY_INTEGRATION_PROJECT"
E2E_PROJECT="$VERIFY_E2E_PROJECT"
APP_IMAGE="$VERIFY_APP_IMAGE"
readonly -a EXPECTED_VERIFIER_CREDENTIAL_NAMES=(
  VALTALLY_POSTGRES_SUPERUSER_PASSWORD
  VALTALLY_MIGRATION_DB_PASSWORD
  VALTALLY_RUNTIME_DB_PASSWORD
  VALTALLY_APP_MASTER_KEY
  VALTALLY_TEST_MIGRATION_DB_PASSWORD
  VALTALLY_TEST_RUNTIME_DB_PASSWORD
  VALTALLY_TEST_DISPATCHER_DB_PASSWORD
)
# Temporary capture directory for the migration race, released even when a check fails
# between creating it and reading it back.
RACE_CAPTURE_DIR=''
# Where the blocked-initialization phase leaves its service logs for the parent shell,
# which runs the privacy scan. The phase itself runs in a subshell and cannot append to
# the capture directly.
BLOCKED_INIT_LOG_DIR=''
BLOCKED_INIT_SCRIPT_DIR=''
BLOCKED_INIT_BARRIER_DIR=''
# Where the contract check parks the committed artifacts while it regenerates them in
# place. Restored on the way out, so a verification run never edits the working tree.
CONTRACT_BACKUP_DIR=''
# The same arrangement for the message catalogs, which the i18n check regenerates in
# place and compares before putting the committed ones back.
CATALOG_BACKUP_DIR=''
# Run-private scanner cache, raw reports, and saved image archive. Raw reports can
# contain matched material and are never printed or retained.
SCANNER_WORK_DIR=''
# A same-type empty overlay for .git. The repository root may be either a normal
# checkout with a .git directory or a linked worktree with a .git file.
GIT_MASK_ROOT=''
GIT_MASK_SOURCE=''
GIT_MASK_OWNER_PID=''

# Synthetic, non-sensitive credentials for disposable instances only. They are
# generated per run and never persisted, so no example in this repository can be
# mistaken for a usable secret.
synthetic_secret() {
  head -c 24 /dev/urandom | od -An -tx1 | tr -d ' \n'
}

synthetic_app_master_key() {
  printf 'hex:'
  head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n'
}

log() { printf '\n\033[1m== %s\033[0m\n' "$*" >&2; }
fail() { printf '\033[31mverify: %s\033[0m\n' "$*" >&2; exit 1; }

require_command() {
  command -v "$1" >/dev/null 2>&1 || fail "required command not found: $1"
}

# ---------------------------------------------------------------------------
# Toolchain container
# ---------------------------------------------------------------------------

prepare_git_metadata_mask() {
  local run_id_slug
  if [[ -n "$GIT_MASK_SOURCE" ]]; then
    if [[ -d "$REPO_ROOT/.git" ]]; then
      [[ -d "$GIT_MASK_SOURCE" ]] || fail "the directory Git mask is unavailable"
    else
      [[ -f "$GIT_MASK_SOURCE" ]] || fail "the file Git mask is unavailable"
    fi
    return 0
  fi
  run_id_slug="${RUN_ID//[^[:alnum:]_.-]/_}"
  GIT_MASK_ROOT="$(
    mktemp -d "${TMPDIR:-/tmp}/valtally-verify-${run_id_slug}-git-mask.XXXXXX"
  )"
  GIT_MASK_OWNER_PID="$BASHPID"
  chmod 700 "$GIT_MASK_ROOT"
  GIT_MASK_SOURCE="$GIT_MASK_ROOT/.git"
  if [[ -d "$REPO_ROOT/.git" ]]; then
    mkdir "$GIT_MASK_SOURCE"
  else
    touch "$GIT_MASK_SOURCE"
  fi
}

TOOLCHAIN_BUILT=0
build_toolchain() {
  [[ "$TOOLCHAIN_BUILT" == 1 ]] && return 0
  log "building the pinned Node 24 toolchain image"
  prepare_owned_image_build "$TOOLCHAIN_IMAGE" \
    || fail "could not claim the toolchain image tag"
  docker build \
    --label "$VERIFY_OWNERSHIP_LABEL=$VERIFY_OWNERSHIP_TOKEN" \
    --target toolchain -f docker/Dockerfile -t "$TOOLCHAIN_IMAGE" . >&2
  record_owned_image "$TOOLCHAIN_IMAGE" || fail "could not record the toolchain image"
  mkdir -p "$REPO_ROOT/.container-home"
  log "installing workspace dependencies from the lockfile"
  toolchain_run pnpm install --frozen-lockfile >&2
  TOOLCHAIN_BUILT=1
}

# toolchain_run [--network NET] [--env NAME ...] -- command...
toolchain_run() {
  local -a docker_args=()
  prepare_git_metadata_mask
  while [[ $# -gt 0 ]]; do
    case "$1" in
      --network) docker_args+=(--network "$2"); shift 2 ;;
      --env) docker_args+=(--env "$2"); shift 2 ;;
      --volume) docker_args+=(--volume "$2"); shift 2 ;;
      --) shift; break ;;
      *) break ;;
    esac
  done
  run_owned_container toolchain --rm --init \
    --user "$(id -u):$(id -g)" \
    --volume "$REPO_ROOT:/workspace" \
    --volume "$GIT_MASK_SOURCE:/workspace/.git:ro" \
    --workdir /workspace \
    --env HOME=/workspace/.container-home \
    --env CI=true \
    "${docker_args[@]}" \
    "$TOOLCHAIN_IMAGE" "$@"
}

BROWSER_BUILT=0
build_browser() {
  [[ "$BROWSER_BUILT" == 1 ]] && return 0
  log "building the pinned browser image"
  prepare_owned_image_build "$BROWSER_IMAGE" \
    || fail "could not claim the browser image tag"
  docker build \
    --label "$VERIFY_OWNERSHIP_LABEL=$VERIFY_OWNERSHIP_TOKEN" \
    --target browser -f docker/Dockerfile -t "$BROWSER_IMAGE" . >&2
  record_owned_image "$BROWSER_IMAGE" || fail "could not record the browser image"
  BROWSER_BUILT=1
}

SCANNER_BUILT=0
build_scanner() {
  [[ "$SCANNER_BUILT" == 1 ]] && return 0
  [[ -d "$VERIFY_SOURCE_CAPSULE" ]] \
    || fail "the exact candidate capsule is unavailable to the scanner build"
  log "building the pinned Trivy scanner image"
  prepare_owned_image_build "$SCANNER_IMAGE" \
    || fail "could not claim the scanner image tag"
  docker build \
    --label "$VERIFY_OWNERSHIP_LABEL=$VERIFY_OWNERSHIP_TOKEN" \
    --target scanner \
    -f "$VERIFY_SOURCE_CAPSULE/docker/Dockerfile" \
    -t "$SCANNER_IMAGE" "$VERIFY_SOURCE_CAPSULE" >&2
  record_owned_image "$SCANNER_IMAGE" || fail "could not record the scanner image"
  SCANNER_BUILT=1
}

scanner_run() {
  local source_mount="$1"
  shift
  local -a source_args=()
  [[ -z "$source_mount" ]] || source_args+=(--volume "$source_mount")
  run_owned_container scanner --rm --init --network none \
    --user "$(id -u):$(id -g)" \
    --volume "$SCANNER_WORK_DIR:/scan" \
    --workdir /scan \
    --env HOME=/scan/home \
    "${source_args[@]}" \
    "$SCANNER_IMAGE" "$@"
}

scanner_prefetch() {
  run_owned_container scanner-prefetch --rm --init \
    --user "$(id -u):$(id -g)" \
    --volume "$SCANNER_WORK_DIR:/scan" \
    --workdir /scan \
    --env HOME=/scan/home \
    "$SCANNER_IMAGE" "$@"
}

# browser_run --network NET [--env NAME ...] -- command...
browser_run() {
  local -a docker_args=()
  prepare_git_metadata_mask
  while [[ $# -gt 0 ]]; do
    case "$1" in
      --network) docker_args+=(--network "$2"); shift 2 ;;
      --env) docker_args+=(--env "$2"); shift 2 ;;
      --) shift; break ;;
      *) break ;;
    esac
  done
  run_owned_container browser --rm --init \
    --user "$(id -u):$(id -g)" \
    --volume "$REPO_ROOT:/workspace" \
    --volume "$GIT_MASK_SOURCE:/workspace/.git:ro" \
    --workdir /workspace \
    --env HOME=/workspace/.container-home \
    --env PLAYWRIGHT_BROWSERS_PATH=/ms-playwright \
    "${docker_args[@]}" \
    "$BROWSER_IMAGE" "$@"
}

# ---------------------------------------------------------------------------
# Disposable Docker resources
# ---------------------------------------------------------------------------

compose_env() {
  export VALTALLY_POSTGRES_SUPERUSER=valtally_superuser
  export VALTALLY_POSTGRES_SUPERUSER_PASSWORD="$(synthetic_secret)"
  export VALTALLY_MIGRATION_DB_PASSWORD="$(synthetic_secret)"
  export VALTALLY_RUNTIME_DB_PASSWORD="$(synthetic_secret)"
  export VALTALLY_APP_MASTER_KEY="$(synthetic_app_master_key)"
  export VALTALLY_TEST_MIGRATION_DB_PASSWORD="$(synthetic_secret)"
  export VALTALLY_TEST_RUNTIME_DB_PASSWORD="$(synthetic_secret)"
  export VALTALLY_TEST_DISPATCHER_DB_PASSWORD="$(synthetic_secret)"
  # Verifier-owned, never inherited: a disposable stack must not be published on an
  # address the host routes, and the log level must stay where the privacy scan expects.
  export VALTALLY_HTTP_PUBLISH=127.0.0.1:0
  export VALTALLY_LOG_LEVEL=info
  # The migration command and the serving command are the same artifact; a run-scoped
  # tag keeps that artifact separable from anything else on the host.
  export VALTALLY_IMAGE="$APP_IMAGE"
}

verify_unconditional_credential_fixture() (
  local marker name value
  local -a generated=()
  marker="$(synthetic_secret)"
  for name in "${EXPECTED_VERIFIER_CREDENTIAL_NAMES[@]}"; do
    export "$name=$marker"
  done

  compose_env
  for name in "${EXPECTED_VERIFIER_CREDENTIAL_NAMES[@]}"; do
    value="${!name-}"
    if [[ "$name" == VALTALLY_APP_MASTER_KEY ]]; then
      [[ "$value" =~ ^hex:[0-9a-f]{64}$ && "$value" != "hex:$marker" ]] \
        || fail "ambient credentials influenced disposable app-key verification"
    else
      [[ "$value" =~ ^[0-9a-f]{48}$ && "$value" != "$marker" ]] \
        || fail "ambient credentials influenced disposable verification"
    fi
    generated+=("$value")
  done
  [[ "$(printf '%s\n' "${generated[@]}" | sort -u | wc -l | tr -d ' ')" \
    == "${#EXPECTED_VERIFIER_CREDENTIAL_NAMES[@]}" ]] \
    || fail "disposable verification credentials are not independent"
)

# Every verification Compose invocation names this repository's definition and reads no
# dotenv file, so neither an ambient COMPOSE_FILE nor a stray .env can substitute a
# different deployment for the one under test. A caller that passes its own --file (the
# blocked-initialization override) is left alone.
verified_compose() {
  local argument
  for argument in "$@"; do
    case "$argument" in
      -f|--file) docker compose --env-file /dev/null "$@"; return $? ;;
    esac
  done
  docker compose --file "$REPO_ROOT/compose.configured.yaml" --env-file /dev/null "$@"
}

assert_no_project_resources() {
  local project="$1" containers volumes networks
  containers="$(
    docker ps -a --filter "label=com.docker.compose.project=$project" --format '{{.ID}}'
  )" || return $?
  volumes="$(
    docker volume ls --filter "label=com.docker.compose.project=$project" --format '{{.Name}}'
  )" || return $?
  networks="$(
    docker network ls --filter "label=com.docker.compose.project=$project" --format '{{.Name}}'
  )" || return $?
  if [[ -n "$containers$volumes$networks" ]]; then
    printf '\033[31mverify: disposable Compose resources remain after teardown\033[0m\n' >&2
    return 1
  fi
}

teardown_project() {
  local project="$1"
  compose_project_is_claimed "$project" \
    || {
      printf '\033[31mverify: refusing to clean an unclaimed Compose project\033[0m\n' >&2
      return 1
    }
  verified_compose -p "$project" down --volumes --remove-orphans --timeout 5 >/dev/null \
    || return $?
  assert_no_project_resources "$project"
}

reset_claimed_project() {
  local project="$1"
  teardown_project "$project" || return $?
  claim_compose_project "$project"
}

# Removes every resource this run created and verifies it is gone. A failed check does
# not excuse skipping that, and a cleanup failure is reported either way: when the run
# had already failed the original status is still what the caller sees, because that is
# the failure worth acting on first.
release_disposable_resources() {
  local cleanup_status=0 step_status=0
  cleanup_owned_standalone_containers
  step_status=$?
  (( step_status == 0 || cleanup_status != 0 )) || cleanup_status=$step_status
  if compose_project_is_claimed "$INTEGRATION_PROJECT"; then
    teardown_project "$INTEGRATION_PROJECT"
    step_status=$?
    (( step_status == 0 || cleanup_status != 0 )) || cleanup_status=$step_status
  fi
  if compose_project_is_claimed "$E2E_PROJECT"; then
    teardown_project "$E2E_PROJECT"
    step_status=$?
    (( step_status == 0 || cleanup_status != 0 )) || cleanup_status=$step_status
  fi
  cleanup_owned_images
  step_status=$?
  (( step_status == 0 || cleanup_status != 0 )) || cleanup_status=$step_status
  return "$cleanup_status"
}

cleanup() {
  local prior_status=$? cleanup_status=0 step_status=0
  trap - EXIT
  set +e

  restore_contract_artifacts
  step_status=$?
  (( step_status == 0 || cleanup_status != 0 )) || cleanup_status=$step_status
  restore_catalogs
  step_status=$?
  (( step_status == 0 || cleanup_status != 0 )) || cleanup_status=$step_status
  if [[ -n "$RACE_CAPTURE_DIR" ]]; then
    remove_registered_private_path "$RACE_CAPTURE_DIR"
    step_status=$?
    (( step_status == 0 || cleanup_status != 0 )) || cleanup_status=$step_status
    (( step_status != 0 )) || RACE_CAPTURE_DIR=''
  fi
  if [[ -n "$BLOCKED_INIT_LOG_DIR" ]]; then
    remove_registered_private_path "$BLOCKED_INIT_LOG_DIR"
    step_status=$?
    (( step_status == 0 || cleanup_status != 0 )) || cleanup_status=$step_status
    (( step_status != 0 )) || BLOCKED_INIT_LOG_DIR=''
  fi
  if [[ "${LINT_FIXTURE_ACTIVE:-0}" == 1 ]]; then
    cleanup_localization_lint_fixture
    step_status=$?
    (( step_status == 0 || cleanup_status != 0 )) || cleanup_status=$step_status
  fi
  if [[ -n "$GIT_MASK_ROOT" && "$GIT_MASK_OWNER_PID" == "$BASHPID" ]]; then
    rm -rf -- "$GIT_MASK_ROOT"
    step_status=$?
    (( step_status == 0 || cleanup_status != 0 )) || cleanup_status=$step_status
  fi

  release_disposable_resources
  step_status=$?
  (( step_status == 0 || cleanup_status != 0 )) || cleanup_status=$step_status
  cleanup_registered_private_paths
  step_status=$?
  (( step_status == 0 || cleanup_status != 0 )) || cleanup_status=$step_status

  if (( prior_status != 0 )); then
    (( cleanup_status == 0 )) \
      || printf '\033[31mverify: cleanup also failed after a failed check\033[0m\n' >&2
    exit "$prior_status"
  fi

  if (( cleanup_status != 0 )); then
    printf '\033[31mverify: cleanup failed on an otherwise-successful run\033[0m\n' >&2
  fi
  exit "$cleanup_status"
}
trap cleanup EXIT

# ---------------------------------------------------------------------------
# Registered checks
# ---------------------------------------------------------------------------

check_format() {
  build_toolchain
  toolchain_run pnpm run format
}

# Where the lint check writes the sources it expects to be rejected. Inside the
# frontend's own tree, because the localization rules are scoped to it and a fixture
# somewhere else would prove nothing about the code that has to obey them.
LINT_FIXTURE_DIR="apps/web/src/lint-fixture-${VERIFY_INVOCATION_ID}"
LINT_FIXTURE_ACTIVE=0

cleanup_localization_lint_fixture() {
  local fixture_root="$REPO_ROOT/$LINT_FIXTURE_DIR"
  local cleanup_status=0 step_status=0
  [[ "$LINT_FIXTURE_ACTIVE" == 1 ]] || return 0
  rm -f -- \
    "$fixture_root/visible-literal.tsx" \
    "$fixture_root/dynamic-identifier.ts" \
    || cleanup_status=$?
  rmdir -- "$fixture_root" || step_status=$?
  (( step_status == 0 || cleanup_status != 0 )) || cleanup_status=$step_status
  (( cleanup_status != 0 )) || LINT_FIXTURE_ACTIVE=0
  return "$cleanup_status"
}

# Proves one localization rule rejects what it exists to reject, through the same lint
# entry point the repository uses rather than a second configuration. Each call writes
# only its own fixture, so another rule cannot mask a regression. The global cleanup
# owns the temporary source until this function removes it on the successful path.
verify_localization_lint_fixture() {
  local fixture_name="$1" expected_rule="$2" accepted_message="$3"
  local fixture_path lint_fixture_root
  local lint_output lint_status=0
  LINT_FIXTURE_DIR="apps/web/src/lint-fixture-${VERIFY_INVOCATION_ID}"
  lint_fixture_root="$REPO_ROOT/$LINT_FIXTURE_DIR"
  fixture_path="$lint_fixture_root/$fixture_name"
  [[ "$LINT_FIXTURE_ACTIVE" == 0 ]] \
    || fail 'localization lint fixture ownership is already active'
  [[ ! -e "$lint_fixture_root" ]] \
    || fail 'localization lint fixture path already exists'
  mkdir "$lint_fixture_root" \
    || fail 'localization lint fixture directory creation failed'
  LINT_FIXTURE_ACTIVE=1

  case "$fixture_name" in
    visible-literal.tsx)
      # Visible text that belongs in a catalog and is not in one.
      cat >"$fixture_path" <<'FIXTURE'
import type { ReactNode } from 'react';

export function VisibleLiteral(): ReactNode {
  return <p>Untranslated visible text</p>;
}
FIXTURE
      ;;
    dynamic-identifier.ts)
      # A message identifier written by hand instead of generated from the message itself.
      cat >"$fixture_path" <<'FIXTURE'
import { defineMessages } from 'react-intl';

const chosen = 'fixture.dynamic';

export const messages = defineMessages({
  dynamic: {
    id: chosen,
    defaultMessage: 'A message whose identifier is not build-generated.',
    description: 'Fixture only.',
  },
});
FIXTURE
      ;;
    *)
      fail "unknown localization lint fixture: $fixture_name"
      ;;
  esac

  capture_private_output lint_output toolchain_run pnpm run lint || lint_status=$?
  cleanup_localization_lint_fixture \
    || fail 'localization lint fixture cleanup failed'

  if (( lint_status == 0 )); then
    fail "$accepted_message"
  fi
  if [[ "$lint_output" != *"$LINT_FIXTURE_DIR/$fixture_name"* ]]; then
    printf '%s\n' "$lint_output" >&2
    fail "lint failed without reporting the expected fixture: $fixture_name"
  fi
  if [[ "$lint_output" != *"$expected_rule"* ]]; then
    printf '%s\n' "$lint_output" >&2
    fail "lint rejected $fixture_name without the expected rule: $expected_rule"
  fi

  log "lint rejected $fixture_name with $expected_rule"
}

check_lint() {
  build_toolchain
  toolchain_run pnpm run lint
  log "checking that lint independently rejects an untranslated visible literal"
  verify_localization_lint_fixture \
    visible-literal.tsx \
    formatjs/no-literal-string-in-jsx \
    "lint accepted the visible JSX literal fixture for formatjs/no-literal-string-in-jsx"
  log "checking that lint independently rejects a hand-written identifier"
  verify_localization_lint_fixture \
    dynamic-identifier.ts \
    formatjs/no-id \
    "lint accepted the hand-written identifier fixture for formatjs/no-id"
}

check_typecheck() {
  build_toolchain
  toolchain_run pnpm run typecheck
}

check_unit() {
  build_toolchain
  verify_lint_fixture_preexisting_content_fixture
  verify_lint_fixture_interrupted_cleanup_fixture
  verify_git_metadata_mask_fixture
  verify_git_mask_subshell_cleanup_fixture
  verify_private_directory_chmod_failure_fixture
  verify_blocked_init_teardown_fixture
  verify_race_capture_cleanup_fixture
  verify_positive_project_reset_fixture
  verify_example_compose_capsule_fixture
  verify_captured_standalone_cleanup_fixture
  verify_owned_output_boundary_fixture lint
  verify_owned_output_boundary_fixture probe
  verify_owned_output_boundary_fixture scanner
  verify_owned_output_boundary_fixture agent-eval
  bash scripts/verify-harness.test.sh
  bash scripts/verify-selection.test.sh
  toolchain_run pnpm run test:unit
  toolchain_run pnpm run build >&2
  toolchain_run node --test scripts/verify-delivery-quality.test.js
}

verify_lint_fixture_preexisting_content_fixture() (
  local diagnostic expected fixture_root marker sentinel state_root status=0
  fixture_root="$REPO_ROOT/$LINT_FIXTURE_DIR"
  state_root="$(
    mktemp -d \
      "${TMPDIR:-/tmp}/valtally-verify-${VERIFY_INVOCATION_ID}-lint-owner.XXXXXX"
  )"
  expected="$state_root/expected"
  sentinel="$fixture_root/owner-sentinel"
  trap 'command rm -f -- "$sentinel"; command rmdir -- "$fixture_root" 2>/dev/null || true; command rm -rf -- "$state_root"' EXIT
  [[ ! -e "$fixture_root" ]] \
    || fail "localization lint ownership fixture path was not initially absent"
  mkdir "$fixture_root"
  marker="$(synthetic_secret)"
  printf '%s' "$marker" >"$expected"
  cp "$expected" "$sentinel"

  toolchain_run() {
    printf '%s\n' \
      "$LINT_FIXTURE_DIR/visible-literal.tsx" \
      'formatjs/no-literal-string-in-jsx'
    return 1
  }

  diagnostic="$(
    (
      trap - EXIT
      verify_localization_lint_fixture \
        visible-literal.tsx \
        formatjs/no-literal-string-in-jsx \
        'lint accepted the synthetic visible literal'
    ) 2>&1
  )" || status=$?

  [[ -f "$sentinel" ]] \
    || fail "localization lint fixture deleted pre-existing content"
  cmp -s "$expected" "$sentinel" \
    || fail "localization lint fixture changed pre-existing content"
  (( status != 0 )) \
    || fail "localization lint fixture claimed a pre-existing directory"
  [[ "$diagnostic" == *'localization lint fixture path already exists'* ]] \
    || fail "localization lint fixture emitted the wrong ownership diagnostic"
)

verify_lint_fixture_interrupted_cleanup_fixture() (
  local diagnostic expected fixture_root marker owned_identifier owned_literal sentinel
  local state_root status=0
  fixture_root="$REPO_ROOT/$LINT_FIXTURE_DIR"
  state_root="$(
    mktemp -d \
      "${TMPDIR:-/tmp}/valtally-verify-${VERIFY_INVOCATION_ID}-lint-interrupt.XXXXXX"
  )"
  expected="$state_root/expected"
  owned_identifier="$fixture_root/dynamic-identifier.ts"
  owned_literal="$fixture_root/visible-literal.tsx"
  sentinel="$fixture_root/unexpected-content"
  trap 'command rm -f -- "$owned_identifier" "$owned_literal" "$sentinel"; command rmdir -- "$fixture_root" 2>/dev/null || true; command rm -rf -- "$state_root"' EXIT
  [[ ! -e "$fixture_root" ]] \
    || fail "interrupted lint cleanup fixture path was not initially absent"
  mkdir "$fixture_root"
  LINT_FIXTURE_ACTIVE=1
  marker="$(synthetic_secret)"
  printf '%s' "$marker" >"$expected"
  cp "$expected" "$owned_identifier"
  cp "$expected" "$owned_literal"
  cp "$expected" "$sentinel"

  diagnostic="$(
    (
      trap - EXIT
      RACE_CAPTURE_DIR=''
      BLOCKED_INIT_LOG_DIR=''
      GIT_MASK_ROOT=''
      restore_contract_artifacts() { return 0; }
      restore_catalogs() { return 0; }
      release_disposable_resources() { return 0; }
      cleanup_registered_private_paths() { return 0; }
      cleanup
    ) 2>&1
  )" || status=$?

  [[ -f "$sentinel" ]] \
    || fail "interrupted lint cleanup deleted unexpected content"
  cmp -s "$expected" "$sentinel" \
    || fail "interrupted lint cleanup changed unexpected content"
  [[ ! -e "$owned_identifier" && ! -e "$owned_literal" ]] \
    || fail "interrupted lint cleanup retained invocation-owned fixtures"
  (( status != 0 )) \
    || fail "interrupted lint cleanup accepted unexpected content"
  [[ "$diagnostic" == *'cleanup failed on an otherwise-successful run'* ]] \
    || fail "interrupted lint cleanup emitted the wrong diagnostic"
)

verify_positive_project_reset_fixture() (
  local definition reset_calls raw_down_calls project phase='initial'
  local inventory_before inventory_after status=0 diagnostic_file calls_file
  definition="$(declare -f check_compose)"
  reset_calls="$(awk 'index($0, "reset_claimed_project \"$E2E_PROJECT\"") { count += 1 } END { print count + 0 }' <<<"$definition")"
  raw_down_calls="$(awk 'index($0, "e2e down --volumes") { count += 1 } END { print count + 0 }' <<<"$definition")"
  [[ "$reset_calls" == 2 && "$raw_down_calls" == 0 ]] \
    || fail "fresh and race resets do not both use positive teardown and reclaim"
  declare -F reset_claimed_project >/dev/null \
    || fail "the positive Compose reset helper is missing"

  diagnostic_file="$(mktemp /tmp/valtally-project-reset-diagnostic.XXXXXX)"
  calls_file="$(mktemp /tmp/valtally-project-reset-calls.XXXXXX)"
  trap 'command rm -f -- "$diagnostic_file" "$calls_file"' EXIT
  initialize_invocation_identity project-reset
  project="$VERIFY_E2E_PROJECT"
  docker() {
    if [[ "$1 $2" == 'ps -a' ]]; then
      printf '%s\n' inventory >>"$calls_file"
      return 0
    fi
    if [[ "$1 $2" == 'volume ls' ]]; then
      [[ "$phase" != residual ]] || printf '%s\n' synthetic-owned-reset-volume
      return 0
    fi
    if [[ "$1 $2" == 'network ls' || "$1" == compose ]]; then
      return 0
    fi
    return 0
  }

  claim_compose_project "$project"
  inventory_before="$(wc -l <"$calls_file" | tr -d ' ')"
  phase=residual
  reset_claimed_project "$project" >/dev/null 2>"$diagnostic_file" || status=$?
  inventory_after="$(wc -l <"$calls_file" | tr -d ' ')"
  (( status != 0 && inventory_after == inventory_before + 1 )) \
    || fail "a residual Compose volume did not stop reset before reclaim"
  grep -Fq 'disposable Compose resources remain after teardown' "$diagnostic_file" \
    || fail "the residual Compose reset emitted the wrong diagnostic"

  phase=clean
  status=0
  inventory_before=$inventory_after
  reset_claimed_project "$project" >/dev/null 2>"$diagnostic_file" || status=$?
  inventory_after="$(wc -l <"$calls_file" | tr -d ' ')"
  (( status == 0 && inventory_after == inventory_before + 2 )) \
    || fail "a clean Compose reset did not teardown and reclaim in order"
)

verify_git_metadata_mask_fixture() {
  toolchain_run sh -eu -c '
    if [ -d /workspace/.git ]; then
      [ -z "$(find /workspace/.git -mindepth 1 -print -quit)" ]
    else
      [ -f /workspace/.git ] && [ ! -s /workspace/.git ]
    fi
  '
}

verify_git_mask_subshell_cleanup_fixture() {
  (
    trap - EXIT
    docker() { return 0; }
    declare -A VERIFY_CLAIMED_PROJECTS=() VERIFY_CLAIMED_IMAGE_TAGS=()
    declare -A VERIFY_CLAIMED_IMAGE_IDS=()
    declare -A VERIFY_CLAIMED_STANDALONE_CONTAINERS=()
    declare -a VERIFY_STANDALONE_CONTAINERS=()
    cleanup
  ) >/dev/null 2>&1
  if [[ -d "$REPO_ROOT/.git" ]]; then
    [[ -d "$GIT_MASK_SOURCE" ]] || fail "subshell cleanup removed the directory Git mask"
  else
    [[ -f "$GIT_MASK_SOURCE" ]] || fail "subshell cleanup removed the file Git mask"
  fi
}

integration_psql() {
  verified_compose -p "$INTEGRATION_PROJECT" exec -T postgres \
    psql --username "$VALTALLY_POSTGRES_SUPERUSER" --dbname valtally --no-psqlrc "$@"
}

# This runs after the shipped initdb.sh has executed roles.sql, database.sql, and
# passwords.sql, and before the integration helper issues any verifier-only password.
assert_fresh_dispatcher_passwordless() {
  local passwordless
  passwordless="$(integration_psql --tuples-only --no-align \
    --command "SELECT rolpassword IS NULL FROM pg_authid WHERE rolname = 'valtally_dispatcher'")" \
    || return $?
  [[ "$passwordless" == t ]] || {
    printf 'verify: shipped fresh initialization gave the dormant dispatcher a password\n' >&2
    return 1
  }
}

# Seeds a server-generated value without displaying or transporting it outside psql,
# proves the fresh-init assertion rejects the state with a constant diagnostic, then
# restores the passwordless M0 posture before the test helper connects.
verify_dispatcher_passwordless_fixture() (
  local fixture diagnostic status=0
  fixture="$(mktemp /tmp/valtally-dispatcher-password.XXXXXX)"
  trap 'rm -f -- "$fixture"' EXIT
  printf '%s\n' \
    '\set QUIET 1' \
    "SELECT md5(random()::text || clock_timestamp()::text) AS fixture_password \\gset" \
    "ALTER ROLE valtally_dispatcher PASSWORD :'fixture_password';" \
    >"$fixture"
  integration_psql --quiet --file - <"$fixture" >/dev/null
  diagnostic="$(assert_fresh_dispatcher_passwordless 2>&1)" || status=$?
  integration_psql --quiet \
    --command 'ALTER ROLE valtally_dispatcher PASSWORD NULL' >/dev/null
  (( status == 1 )) \
    || fail "the fresh-init dispatcher password assertion accepted a seeded password"
  [[ "$diagnostic" == \
    'verify: shipped fresh initialization gave the dormant dispatcher a password' ]] \
    || fail "the fresh-init dispatcher password assertion disclosed mutable state"
)

# Real PostgreSQL, started from the same Compose definition the release uses, so
# integration evidence and the deployed database are never different services.
check_integration() {
  local E2E_LOG_CAPTURE='' LAST_CAPTURE_OUTPUT=''
  local -a E2E_LOG_LABELS=()
  local start_status=0 passwordless_status=0 test_status=0 before_logs_status=0
  local stop_status=0 after_logs_status=0
  local test_output
  build_toolchain
  compose_env
  claim_compose_project "$INTEGRATION_PROJECT" \
    || fail "could not claim the integration Compose project"
  capture_invocation integration-start-postgres \
    verified_compose -p "$INTEGRATION_PROJECT" up -d --wait postgres \
    || start_status=$?
  if (( start_status != 0 )); then
    require_private_verifier_capture "$E2E_LOG_CAPTURE" || exit 1
    printf '%s\n' "$E2E_LOG_CAPTURE" >&2
    fail "could not start the integration PostgreSQL service"
  fi
  capture_invocation integration-dispatcher-passwordless assert_fresh_dispatcher_passwordless \
    || passwordless_status=$?
  if (( passwordless_status != 0 )); then
    require_private_verifier_capture "$E2E_LOG_CAPTURE" || exit 1
    printf '%s\n' "$E2E_LOG_CAPTURE" >&2
    fail "the shipped fresh-init dispatcher password posture is not default-deny"
  fi
  verify_dispatcher_passwordless_fixture
  local network="${INTEGRATION_PROJECT}_default"
  export VALTALLY_TEST_POSTGRES_URL="postgresql://${VALTALLY_POSTGRES_SUPERUSER}:${VALTALLY_POSTGRES_SUPERUSER_PASSWORD}@postgres:5432/valtally"
  capture_invocation integration-tests toolchain_run \
    --network "$network" \
    --env VALTALLY_TEST_POSTGRES_URL \
    --env VALTALLY_TEST_MIGRATION_DB_PASSWORD \
    --env VALTALLY_TEST_RUNTIME_DB_PASSWORD \
    --env VALTALLY_TEST_DISPATCHER_DB_PASSWORD \
    -- pnpm run test:integration \
    || test_status=$?
  test_output="$LAST_CAPTURE_OUTPUT"
  capture_invocation integration-postgres-before-shutdown \
    verified_compose -p "$INTEGRATION_PROJECT" logs --no-color postgres \
    || before_logs_status=$?
  capture_invocation integration-stop-postgres \
    verified_compose -p "$INTEGRATION_PROJECT" stop postgres \
    || stop_status=$?
  capture_invocation integration-postgres-after-shutdown \
    verified_compose -p "$INTEGRATION_PROJECT" logs --no-color postgres \
    || after_logs_status=$?
  assert_capture_labels \
    integration-start-postgres \
    integration-dispatcher-passwordless \
    integration-tests \
    integration-postgres-before-shutdown \
    integration-stop-postgres \
    integration-postgres-after-shutdown
  verify_capture_privacy_fixture
  require_private_verifier_capture "$E2E_LOG_CAPTURE"
  if (( test_status != 0 || before_logs_status != 0 || stop_status != 0 || after_logs_status != 0 )); then
    printf '%s\n' "$E2E_LOG_CAPTURE" >&2
    fail "integration verification failed after privacy-safe capture"
  fi
  printf '%s\n' "$test_output"
  teardown_project "$INTEGRATION_PROJECT"
}

# The deployment boundary. Everything below is asserted against the artifact an
# operator actually runs: the multi-stage image, the shipped Compose file, and a real
# PostgreSQL — never a stand-in.
e2e() { verified_compose -p "$E2E_PROJECT" "$@"; }

# Compose's declared pull policy rebuilds an application image on ordinary `up` calls.
# Only the browser's initial deployment and the explicit fresh-host fixture may do so;
# naming those two call sites keeps later lifecycle checks on the image identity already
# claimed by this invocation.
e2e_building_up() { verified_compose -p "$E2E_PROJECT" up "$@"; }

find_inline_sensitive_docker_env_assignments() {
  awk '
    index($0, "--env") == 0 { next }
    $0 ~ /VALTALLY_[A-Z0-9_]*=/ || $0 ~ /PROBE_URL=/ { print FNR }
  ' "$REPO_ROOT/scripts/verify.sh"
}

verify_name_only_docker_env_fixture() {
  [[ -z "$(find_inline_sensitive_docker_env_assignments)" ]] \
    || fail "a sensitive Docker environment value is present in process arguments"
}

# The verification run owns where the application is published and how loudly it logs.
# Inheriting either from the environment could bind a disposable stack to a routable
# address or raise the log level past what the credential scan was designed around.
verify_unconditional_runtime_settings_fixture() (
  export VALTALLY_HTTP_PUBLISH=0.0.0.0:9
  export VALTALLY_LOG_LEVEL=trace

  compose_env
  [[ "$VALTALLY_HTTP_PUBLISH" == 127.0.0.1:* ]] \
    || fail "ambient configuration chose the verification publish address"
  [[ "$VALTALLY_LOG_LEVEL" == info ]] \
    || fail "ambient configuration chose the verification log level"
)

# An ambient COMPOSE_FILE would silently substitute a different deployment definition
# for the one under test, so every verification invocation names this repository's file.
verify_compose_file_isolation_fixture() (
  compose_env
  export COMPOSE_FILE=/nonexistent/valtally-ambient-compose.yaml
  verified_compose -p "valtally-verify-${RUN_ID}-isolation" config --quiet >/dev/null 2>&1 \
    || fail "a verification Compose invocation is influenced by an ambient COMPOSE_FILE"
)

verify_explicit_compose_env_fixture() (
  local compose_calls=0 unsafe_calls=0 project="${E2E_PROJECT}-dotenv-fixture"
  docker() {
    if [[ "$1" == compose ]]; then
      local arg previous='' explicit_env=0 explicit_file=0
      compose_calls=$((compose_calls + 1))
      shift
      for arg in "$@"; do
        [[ "$previous" == --env-file && "$arg" == /dev/null ]] && explicit_env=1
        [[ "$previous" == -f || "$previous" == --file ]] && explicit_file=1
        previous="$arg"
      done
      (( explicit_env == 1 && explicit_file == 1 )) || unsafe_calls=$((unsafe_calls + 1))
    fi
    return 0
  }

  e2e config
  claim_compose_project "$project"
  teardown_project "$project"
  (( compose_calls == 2 && unsafe_calls == 0 )) \
    || fail "a verification Compose invocation does not pin its dotenv and definition"
)

# These helpers mutate capture variables dynamically scoped by the active check,
# keeping selected checks independent while retaining one shared implementation.
append_capture() {
  local label="$1" output="$2"
  E2E_LOG_LABELS+=("$label")
  E2E_LOG_CAPTURE+="=== invocation: $label ==="$'\n'"$output"$'\n'
}

capture_invocation() {
  local capture_label="$1" capture_output='' capture_status=0
  shift
  capture_private_output capture_output "$@" || capture_status=$?
  LAST_CAPTURE_OUTPUT="$capture_output"
  append_capture "$capture_label" "$capture_output"
  return "$capture_status"
}

verify_captured_standalone_cleanup_fixture() (
  local state_root name owner argument cleanup_status=0
  local first_status=0 second_status=0
  local container_id='1111111111111111111111111111111111111111111111111111111111111111'
  local -a E2E_LOG_LABELS=()
  local E2E_LOG_CAPTURE='' LAST_CAPTURE_OUTPUT=''

  state_root="$(mktemp -d /tmp/valtally-captured-container.XXXXXX)"
  trap 'cleanup_registered_private_paths >/dev/null 2>&1 || true; command rm -rf -- "$state_root"' EXIT
  initialize_invocation_identity captured-cleanup

  docker() {
    if [[ "$1 $2" == 'container ls' ]]; then
      name=''
      for argument in "$@"; do
        if [[ "$argument" == name=^/* ]]; then
          name="${argument#name=^/}"
          name="${name::-1}"
        fi
      done
      if [[ -n "$name" && -f "$state_root/$name.owner" ]]; then
        printf '%s\t%s\n' "$name" "$container_id"
      fi
      return 0
    fi
    if [[ "$1 $2" == 'container inspect' ]]; then
      name="${*: -1}"
      [[ -f "$state_root/$name.owner" ]] || return 1
      command cat "$state_root/$name.owner"
      return 0
    fi
    if [[ "$1 $2" == 'rm -f' ]]; then
      name="$3"
      command rm -f -- "$state_root/$name.owner"
      printf '%s\n' "$name" >>"$state_root/removed"
      return 0
    fi
    if [[ "$1" == run ]]; then
      shift
      name=''
      owner=''
      while (( $# > 0 )); do
        case "$1" in
          --name)
            name="$2"
            shift 2
            ;;
          --label)
            [[ "$2" != "$VERIFY_OWNERSHIP_LABEL="* ]] \
              || owner="${2#*=}"
            shift 2
            ;;
          *)
            shift
            ;;
        esac
      done
      [[ -n "$name" && "$owner" == "$VERIFY_OWNERSHIP_TOKEN" ]] || return 63
      printf '%s\n' "$owner" >"$state_root/$name.owner"
      printf 'synthetic captured container output\n'
      return 61
    fi
    return 0
  }

  capture_invocation captured-first \
    run_owned_container captured --rm synthetic-image true || first_status=$?
  capture_invocation captured-second \
    run_owned_container captured --rm synthetic-image true || second_status=$?
  cleanup_owned_standalone_containers || cleanup_status=$?

  [[ ! -e "$state_root/valtally-verify-${VERIFY_INVOCATION_ID}-captured-1.owner" \
    && ! -e "$state_root/valtally-verify-${VERIFY_INVOCATION_ID}-captured-2.owner" ]] \
    || fail "captured standalone cleanup left an owned synthetic resource"
  (( first_status == 61 && second_status == 61 && cleanup_status == 0 )) \
    || fail "captured standalone commands did not preserve their direct statuses"
  (( VERIFY_STANDALONE_SEQUENCE == 2 )) \
    || fail "captured standalone sequence did not survive into the parent shell"
  (( ${#VERIFY_STANDALONE_CONTAINERS[@]} == 0 )) \
    || fail "captured standalone cleanup retained an owned resource claim"
  [[ -f "$state_root/removed" \
    && "$(wc -l <"$state_root/removed" | tr -d ' ')" == 2 ]] \
    || fail "captured standalone cleanup did not remove every owned synthetic resource"
  [[ "$E2E_LOG_CAPTURE" == *'synthetic captured container output'* ]] \
    || fail "captured standalone output did not reach the parent capture"
)

# Exercises every output consumer that can launch a standalone verifier container.
# The fake daemon leaves one uniquely owned resource behind, so only ownership state
# that returned to this caller can remove it. No synthetic payload is printed.
verify_owned_output_boundary_fixture() (
  local boundary="$1" state_root name argument command_text query_name=''
  local cleanup_phase=0 removed=0 expected_sequence=1 run_number=0
  local blocked_probe_boundary=0 agent_eval_evidence_boundary=0
  local container_id='2222222222222222222222222222222222222222222222222222222222222222'
  local -a E2E_LOG_LABELS=()
  local E2E_LOG_CAPTURE='' LAST_CAPTURE_OUTPUT=''

  state_root="$(mktemp -d /tmp/valtally-owned-output-boundary.XXXXXX)"
  trap 'cleanup_localization_lint_fixture >/dev/null 2>&1 || true; command rm -rf -- "$state_root"; cleanup_registered_private_paths >/dev/null 2>&1 || true' EXIT
  initialize_invocation_identity "owned-${boundary}"
  compose_env
  TOOLCHAIN_IMAGE='synthetic-toolchain-image'
  RUN_ID="$VERIFY_INVOCATION_ID"
  GIT_MASK_ROOT="$state_root/git-mask"
  GIT_MASK_SOURCE="$GIT_MASK_ROOT/.git"
  GIT_MASK_OWNER_PID="$BASHPID"
  mkdir -p "$GIT_MASK_ROOT"
  : >"$state_root/runs"
  if [[ -d "$REPO_ROOT/.git" ]]; then mkdir "$GIT_MASK_SOURCE"; else touch "$GIT_MASK_SOURCE"; fi

  docker() {
    if [[ "$1 $2" == 'container ls' ]]; then
      query_name=''
      for argument in "$@"; do
        if [[ "$argument" == name=^/* ]]; then
          query_name="${argument#name=^/}"
          query_name="${query_name::-1}"
        fi
      done
      if (( cleanup_phase == 1 )) && [[ -f "$state_root/$query_name.owner" ]]; then
        printf '%s\t%s\n' "$query_name" "$container_id"
      fi
      return 0
    fi
    if [[ "$1 $2" == 'container inspect' ]]; then
      printf '%s\n' "$VERIFY_OWNERSHIP_TOKEN"
      return 0
    fi
    if [[ "$1 $2" == 'rm -f' ]]; then
      command rm -f -- "$state_root/$3.owner"
      removed=$((removed + 1))
      return 0
    fi
    if [[ "$1" == run ]]; then
      name=''
      argument=''
      for command_text in "$@"; do
        [[ "$argument" == --name ]] && name="$command_text"
        argument="$command_text"
      done
      command_text="$*"
      run_number="$(wc -l <"$state_root/runs")"
      run_number=$((run_number + 1))
      printf '%s\n' "$name" >>"$state_root/runs"
      if [[ "$boundary" != probe || "$run_number" != 1 ]]; then
        printf '%s\n' "$VERIFY_OWNERSHIP_TOKEN" >"$state_root/$name.owner"
      fi
      case "$command_text" in
        *'pnpm run lint'*)
          printf '%s\n' \
            "$LINT_FIXTURE_DIR/visible-literal.tsx" \
            'formatjs/no-literal-string-in-jsx'
          return 1
          ;;
        *'verify-delivery-quality.js scan'*)
          printf '%s\n' '{"summary":"synthetic"}'
          ;;
        *'agent-eval manifest'*)
          printf '%s\t%s\t%s\n' \
            synthetic-case \
            0000000000000000000000000000000000000000 \
            1111111111111111111111111111111111111111
          ;;
        *'fetch(process.env.PROBE_URL)'*)
          printf '%s' '200 {"status":"ready"}'
          ;;
      esac
      return 0
    fi
    return 0
  }

  case "$boundary" in
    lint)
      verify_localization_lint_fixture \
        visible-literal.tsx \
        formatjs/no-literal-string-in-jsx \
        'lint accepted the synthetic visible literal'
      ;;
    probe)
      expected_sequence=2
      assert_probe /health/ready '200 {"status":"ready"}'
      assert_probe /health/ready '200 {"status":"ready"}'
      [[ "$(declare -f verify_blocked_final_init)" != *'$(probe /health/ready)'* ]] \
        || blocked_probe_boundary=1
      ;;
    scanner)
      create_registered_private_directory scanner-boundary
      SCANNER_WORK_DIR="$VERIFY_PRIVATE_DIRECTORY"
      : >"$SCANNER_WORK_DIR/synthetic.json"
      : >"$SCANNER_WORK_DIR/synthetic.stdout"
      : >"$SCANNER_WORK_DIR/synthetic.stderr"
      consume_scanner_report filesystem synthetic '' '' >/dev/null
      ;;
    agent-eval)
      collect_agent_eval_git_evidence_from_manifest() {
        [[ "$3" == synthetic-case$'\t'0000000000000000000000000000000000000000$'\t'1111111111111111111111111111111111111111 ]] \
          || return 72
        VERIFY_EVAL_GIT_EVIDENCE=$'synthetic-case\t1\t1\t1\t1\t1\n'
      }
      VERIFY_CANDIDATE_COMMIT=1111111111111111111111111111111111111111
      collect_agent_eval_git_evidence >/dev/null
      [[ "$(declare -f check_agent_eval)" != *'$(collect_agent_eval_git_evidence)'* ]] \
        || agent_eval_evidence_boundary=1
      ;;
    *) fail 'unknown owned output boundary fixture' ;;
  esac

  cleanup_phase=1
  cleanup_owned_standalone_containers
  [[ -z "$(find "$state_root" -name '*.owner' -print -quit)" ]] \
    || fail "$boundary standalone output boundary escaped parent cleanup"
  (( VERIFY_STANDALONE_SEQUENCE == expected_sequence )) \
    || fail "$boundary standalone output sequence did not survive in the parent shell"
  (( ${#VERIFY_STANDALONE_CONTAINERS[@]} == 0 )) \
    || fail "$boundary standalone output cleanup retained a resource claim"
  (( removed == 1 )) \
    || fail "$boundary standalone output cleanup did not remove its synthetic resource"
  (( blocked_probe_boundary == 0 )) \
    || fail 'blocked readiness probe owns no container below a subshell'
  (( agent_eval_evidence_boundary == 0 )) \
    || fail 'agent-eval evidence is captured outside its ownership shell'
)

require_private_capture() {
  local captured="$1" secret
  shift
  for secret in "$@"; do
    if [[ -n "$secret" && "$captured" == *"$secret"* ]]; then
      printf '\033[31mverify: captured output failed credential scan\033[0m\n' >&2
      return 1
    fi
  done
}

require_private_verifier_capture() {
  require_private_capture \
    "$1" \
    "$VALTALLY_POSTGRES_SUPERUSER_PASSWORD" \
    "$VALTALLY_MIGRATION_DB_PASSWORD" \
    "$VALTALLY_RUNTIME_DB_PASSWORD" \
    "$VALTALLY_APP_MASTER_KEY" \
    "$VALTALLY_TEST_MIGRATION_DB_PASSWORD" \
    "$VALTALLY_TEST_RUNTIME_DB_PASSWORD" \
    "$VALTALLY_TEST_DISPATCHER_DB_PASSWORD"
}

assert_label_contains() {
  local label="$1" needle="$2" section
  section="$(
    awk -v header="=== invocation: $label ===" '
      $0 == header { inside = 1; next }
      /^=== invocation: / { inside = 0 }
      inside { print }
    ' <<<"$E2E_LOG_CAPTURE"
  )"
  [[ -n "$section" ]] || fail "the $label capture is empty"
  [[ "$section" == *"$needle"* ]] \
    || fail "the $label capture holds no evidence from $needle"
}

assert_capture_labels() {
  local expected found
  (( ${#E2E_LOG_LABELS[@]} == $# )) \
    || fail "captured invocation label count does not match the expected set"
  for expected in "$@"; do
    found=0
    local actual
    for actual in "${E2E_LOG_LABELS[@]}"; do
      [[ "$actual" == "$expected" ]] && found=$((found + 1))
    done
    (( found == 1 )) || fail "captured invocation label set is incomplete"
  done
}

verify_capture_privacy_fixture() {
  local marker diagnostic status=0
  marker="$(synthetic_secret)"
  diagnostic="$(require_private_capture "$marker" "$marker" 2>&1)" || status=$?
  (( status == 1 )) || fail "credential-scan negative fixture did not fail safely"
  [[ "$diagnostic" != *"$marker"* ]] \
    || fail "credential-scan negative fixture disclosed its marker"
  verify_verifier_credential_privacy_fixture
}

verify_verifier_credential_privacy_fixture() (
  local credential marker diagnostic status
  compose_env
  for credential in "${EXPECTED_VERIFIER_CREDENTIAL_NAMES[@]}"; do
    marker="$(synthetic_secret)"
    export "$credential=$marker"
    status=0
    diagnostic="$(require_private_verifier_capture "$marker" 2>&1)" || status=$?
    (( status == 1 )) \
      || fail "the verifier credential scan omitted $credential"
    [[ "$diagnostic" != *"$marker"* ]] \
      || fail "the verifier credential scan disclosed a synthetic marker"
  done
)

verify_cleanup_failure_fixture() (
  local compose_evidence diagnostic later_probe probe status=0
  probe="$(
    mktemp -d \
      "${TMPDIR:-/tmp}/valtally-verify-${VERIFY_INVOCATION_ID}-cleanup-first-status.XXXXXX"
  )"
  later_probe="$(
    mktemp -d \
      "${TMPDIR:-/tmp}/valtally-verify-${VERIFY_INVOCATION_ID}-cleanup-later-path.XXXXXX"
  )"
  compose_evidence="$probe/compose-attempted"
  trap 'command rm -rf -- "$probe" "$later_probe"' EXIT
  diagnostic="$(
    (
      trap - EXIT
      rm() {
        [[ " $* " != *" $probe "* ]] || return 29
        command rm "$@"
      }
      docker() {
        if [[ "$1" == compose ]]; then
          [[ " $* " == *" -p $INTEGRATION_PROJECT down "* ]] \
            && : >"$compose_evidence"
          return 23
        fi
        return 0
      }
      declare -A VERIFY_CLAIMED_IMAGE_TAGS=() VERIFY_CLAIMED_IMAGE_IDS=()
      declare -a VERIFY_STANDALONE_CONTAINERS=()
      VERIFY_CLAIMED_PROJECTS["$INTEGRATION_PROJECT"]="$VERIFY_OWNERSHIP_TOKEN"
      VERIFY_REGISTERED_PRIVATE_PATHS["$probe"]="$VERIFY_OWNERSHIP_TOKEN"
      VERIFY_REGISTERED_PRIVATE_PATHS["$later_probe"]="$VERIFY_OWNERSHIP_TOKEN"
      VERIFY_PRIVATE_PATH_ORDER+=("$probe" "$later_probe")
      RACE_CAPTURE_DIR="$probe"
      cleanup
    ) 2>&1
  )" || status=$?
  (( status == 29 )) \
    || fail "cleanup did not preserve its first private-path failure"
  [[ "$diagnostic" == *'cleanup failed on an otherwise-successful run'* ]] \
    || fail "the cleanup failure fixture did not produce a safe diagnostic"
  [[ -d "$probe" ]] || fail "cleanup fixture graded after outer safety cleanup"
  [[ ! -e "$later_probe" ]] \
    || fail "cleanup stopped before removing its later private path"
  [[ -f "$compose_evidence" ]] \
    || fail "cleanup stopped before attempting Compose teardown"
)

# When a check has already failed, cleanup must still run, still verify that scoped
# resources are gone, and still say so if it could not — otherwise a failed run quietly
# leaves Docker state behind and the failure that hid it is never reported.
verify_failed_check_cleanup_fixture() (
  local probe diagnostic status=0
  probe="$(
    mktemp -d \
      "${TMPDIR:-/tmp}/valtally-verify-${VERIFY_INVOCATION_ID}-cleanup-probe.XXXXXX"
  )"
  trap 'command rm -rf -- "$probe"' EXIT
  diagnostic="$(
    (
      trap - EXIT
      set +e
      docker() { [[ "$1" == compose ]] && return 23; return 0; }
      declare -A VERIFY_CLAIMED_IMAGE_TAGS=() VERIFY_CLAIMED_IMAGE_IDS=()
      declare -a VERIFY_STANDALONE_CONTAINERS=()
      VERIFY_CLAIMED_PROJECTS["$INTEGRATION_PROJECT"]="$VERIFY_OWNERSHIP_TOKEN"
      VERIFY_REGISTERED_PRIVATE_PATHS["$probe"]="$VERIFY_OWNERSHIP_TOKEN"
      VERIFY_PRIVATE_PATH_ORDER+=("$probe")
      RACE_CAPTURE_DIR="$probe"
      (exit 7)
      cleanup
    ) 2>&1
  )" || status=$?
  (( status == 7 )) \
    || fail "cleanup after a failed check did not preserve the check's exit status"
  [[ "$diagnostic" == *'cleanup also failed after a failed check'* ]] \
    || fail "cleanup after a failed check discarded its own failure"
  [[ ! -d "$probe" ]] \
    || fail "cleanup after a failed check left a capture directory behind"
)

verify_blocked_init_teardown_fixture() (
  local barrier_dir script_dir status=0
  initialize_invocation_identity blocked-init-cleanup
  trap 'cleanup_registered_private_paths >/dev/null 2>&1 || true' EXIT
  create_registered_private_directory blocked-init-script
  script_dir="$VERIFY_PRIVATE_DIRECTORY"
  create_registered_private_directory blocked-init-barrier
  barrier_dir="$VERIFY_PRIVATE_DIRECTORY"
  teardown_project() { return 23; }

  cleanup_blocked_final_init_resources "$barrier_dir" "$script_dir" '' \
    || status=$?
  (( status == 23 )) \
    || fail "blocked-initialization cleanup did not propagate teardown status 23"
  [[ ! -e "$barrier_dir" && ! -e "$script_dir" ]] \
    || fail "blocked-initialization cleanup left a private directory behind"
)

verify_private_directory_chmod_failure_fixture() (
  local diagnostic probe status=0
  initialize_invocation_identity private-chmod-cleanup
  probe="$(
    command mktemp -d \
      "${TMPDIR:-/tmp}/valtally-verify-${VERIFY_INVOCATION_ID}-chmod-failure.XXXXXX"
  )"
  trap 'command rm -rf -- "$probe"' EXIT
  diagnostic="$(
    (
      trap - EXIT
      set +e
      mktemp() { printf '%s\n' "$probe"; }
      chmod() {
        [[ "$#" == 2 && "$1" == 700 && "$2" == "$probe" ]] || return 38
        return 37
      }
      create_registered_private_directory chmod-failure
      cleanup
    ) 2>&1
  )" || status=$?
  (( status == 37 )) \
    || fail "private-directory cleanup did not preserve chmod status 37"
  [[ ! -e "$probe" ]] \
    || fail "chmod failure left its allocated private directory behind"
  [[ -z "$diagnostic" ]] \
    || fail "private-directory chmod cleanup emitted an unexpected diagnostic"
)

create_race_capture_directory() {
  create_registered_private_directory race-capture || return $?
  RACE_CAPTURE_DIR="$VERIFY_PRIVATE_DIRECTORY"
}

verify_race_capture_cleanup_fixture() (
  local diagnostic probe status=0
  initialize_invocation_identity race-capture-cleanup
  probe="$(
    mktemp -d \
      "${TMPDIR:-/tmp}/valtally-verify-${VERIFY_INVOCATION_ID}-race-fixture.XXXXXX"
  )"
  trap 'command rm -rf -- "$probe"' EXIT
  diagnostic="$(
    (
      trap - EXIT
      set +e
      mktemp() { printf '%s\n' "$probe"; }
      create_race_capture_directory
      (exit 41)
      cleanup
    ) 2>&1
  )" || status=$?
  (( status == 41 )) \
    || fail "race-capture cleanup did not preserve the synthetic check status"
  [[ ! -e "$probe" ]] \
    || fail "failure immediately after race-directory creation left its private root behind"
  [[ -z "$diagnostic" ]] \
    || fail "race-capture cleanup emitted an unexpected diagnostic"
)

cleanup_blocked_final_init_resources() {
  local barrier_dir="$1" script_dir="$2" up_pid="$3"
  local cleanup_status=0 step_status=0

  : >"$barrier_dir/release"
  step_status=$?
  (( step_status == 0 || cleanup_status != 0 )) || cleanup_status=$step_status
  if [[ -n "$up_pid" ]]; then
    wait "$up_pid" >/dev/null 2>&1
    step_status=$?
    (( step_status == 0 || cleanup_status != 0 )) || cleanup_status=$step_status
  fi
  teardown_project "$E2E_PROJECT"
  step_status=$?
  (( step_status == 0 || cleanup_status != 0 )) || cleanup_status=$step_status
  remove_registered_private_path "$barrier_dir"
  step_status=$?
  (( step_status == 0 || cleanup_status != 0 )) || cleanup_status=$step_status
  remove_registered_private_path "$script_dir"
  step_status=$?
  (( step_status == 0 || cleanup_status != 0 )) || cleanup_status=$step_status
  return "$cleanup_status"
}

verify_blocked_final_init() (
  local barrier_dir override postgres_id deadline attempts health service service_id service_status
  local logged script_dir script_dir_mode
  local up_pid='' up_status=0
  # Two directories with different jobs. The sentinel directory is writable by the
  # container so initialization can announce itself and wait; the script directory is
  # not, because the container executes what is in it as root.
  script_dir="$BLOCKED_INIT_SCRIPT_DIR"
  chmod 700 "$script_dir"
  barrier_dir="$BLOCKED_INIT_BARRIER_DIR"
  chmod 777 "$barrier_dir"
  override="$script_dir/compose.yaml"

  finish_blocked_final_init() {
    local prior_status=$? cleanup_status=0
    trap - EXIT
    set +e
    cleanup_blocked_final_init_resources "$barrier_dir" "$script_dir" "$up_pid" \
      || cleanup_status=$?
    if (( prior_status != 0 )); then
      (( cleanup_status == 0 )) \
        || printf '\033[31mverify: blocked-initialization cleanup also failed\033[0m\n' >&2
      exit "$prior_status"
    fi
    exit "$cleanup_status"
  }
  trap finish_blocked_final_init EXIT

  printf '%s\n' \
    '#!/bin/sh' \
    'set -eu' \
    ': > /valtally-init-barrier/entered' \
    'while [ ! -e /valtally-init-barrier/release ]; do sleep 0.1; done' \
    >"$script_dir/block.sh"
  chmod 755 "$script_dir/block.sh"

  # The container executes this script as root during initialization, so the directory
  # it is bind-mounted from must not be writable by other local users — any of them
  # could otherwise replace what that root process runs.
  script_dir_mode="$(stat -c '%a' "$script_dir")"
  if (( 8#$script_dir_mode & 0002 )); then
    return 35
  fi
  printf '%s\n' \
    'services:' \
    '  postgres:' \
    '    volumes:' \
    '      - type: bind' \
    "        source: $barrier_dir" \
    '        target: /valtally-init-barrier' \
    '      - type: bind' \
    "        source: $script_dir/block.sh" \
    '        target: /docker-entrypoint-initdb.d/99-valtally-block-final-init.sh' \
    '        read_only: true' \
    >"$override"

  e2e -f "$REPO_ROOT/compose.configured.yaml" -f "$override" up --no-build -d &
  up_pid=$!
  deadline=$((SECONDS + 30))
  while [[ ! -e "$barrier_dir/entered" && SECONDS -lt deadline ]]; do
    sleep 0.1
  done
  if [[ ! -e "$barrier_dir/entered" ]]; then
    e2e -f "$REPO_ROOT/compose.configured.yaml" -f "$override" logs --no-color postgres
    return 30
  fi

  postgres_id="$(e2e -f "$REPO_ROOT/compose.configured.yaml" -f "$override" ps -q postgres)"
  attempts=0
  while (( attempts < 2 && SECONDS < deadline )); do
    attempts="$(docker inspect -f '{{len .State.Health.Log}}' "$postgres_id")"
    (( attempts >= 2 )) || sleep 0.1
  done
  if (( attempts < 2 )); then
    e2e -f "$REPO_ROOT/compose.configured.yaml" -f "$override" logs --no-color postgres
    return 34
  fi
  health="$(docker inspect -f '{{.State.Health.Status}}' "$postgres_id")"
  [[ "$health" == starting ]] || return 31

  for service in migrate app; do
    service_id="$(e2e -f "$REPO_ROOT/compose.configured.yaml" -f "$override" ps -a -q "$service")"
    [[ -n "$service_id" ]] || return 32
    service_status="$(docker inspect -f '{{.State.Status}}' "$service_id")"
    [[ "$service_status" == created ]] || return 32
  done

  : >"$barrier_dir/release"
  wait "$up_pid" || up_status=$?
  up_pid=''
  (( up_status == 0 )) || return 33
  e2e -f "$REPO_ROOT/compose.configured.yaml" -f "$override" up --no-build -d --wait
  local ready_response
  ready_response="$(
    e2e -f "$REPO_ROOT/compose.configured.yaml" -f "$override" exec -T app \
      node --input-type=module \
      -e 'const r = await fetch("http://127.0.0.1:8080/health/ready"); process.stdout.write(`${r.status} ${await r.text()}`);'
  )" || return 33
  [[ "$ready_response" == '200 {"status":"ready"}' ]] || return 33
  # This phase deployed a complete stack of its own. Its logs are handed to the parent
  # shell before teardown discards them, so they reach the credential scan.
  local logged
  for logged in postgres migrate app; do
    e2e -f "$REPO_ROOT/compose.configured.yaml" -f "$override" logs --no-color "$logged" \
      >"$BLOCKED_INIT_LOG_DIR/$logged.log" 2>&1
  done
)

# One HTTP request over the Compose network, printed as "<status> <body>".
probe() {
  local PROBE_URL="http://app:8080$1"
  export PROBE_URL
  toolchain_run --network "${E2E_PROJECT}_default" --env PROBE_URL -- \
    node --input-type=module \
    -e 'const r = await fetch(process.env.PROBE_URL); process.stdout.write(`${r.status} ${await r.text()}`);'
}

fail_probe_privately() {
  local label="$1" actual="$2" message="$3"
  append_capture "$label" "$actual"
  capture_invocation "${label}-app-logs" e2e logs --no-color app || true
  require_private_verifier_capture "$E2E_LOG_CAPTURE" || exit 1
  printf '%s\n' "$E2E_LOG_CAPTURE" >&2
  fail "$message"
}

await_probe() {
  local path="$1" expected="$2" deadline=$((SECONDS + 90)) actual=''
  while (( SECONDS < deadline )); do
    capture_private_output actual probe "$path" || true
    [[ "$actual" == "$expected" ]] && return 0
    sleep 1
  done
  fail_probe_privately probe-timeout "$actual" "GET $path did not return the expected response"
}

assert_probe() {
  local actual
  capture_private_output actual probe "$1" || true
  [[ "$actual" == "$2" ]] \
    || fail_probe_privately probe-mismatch "$actual" "GET $1 did not return the expected response"
}

verify_failure_diagnostic_privacy_fixture() {
  local marker diagnostic status=0
  marker="$(synthetic_secret)"
  diagnostic="$(
    (
      local E2E_LOG_CAPTURE='' LAST_CAPTURE_OUTPUT=''
      local -a E2E_LOG_LABELS=()
      export VALTALLY_POSTGRES_SUPERUSER_PASSWORD="$(synthetic_secret)"
      export VALTALLY_MIGRATION_DB_PASSWORD="$(synthetic_secret)"
      export VALTALLY_RUNTIME_DB_PASSWORD="$marker"
      export VALTALLY_APP_MASTER_KEY="$(synthetic_app_master_key)"
      export VALTALLY_TEST_MIGRATION_DB_PASSWORD="$(synthetic_secret)"
      export VALTALLY_TEST_RUNTIME_DB_PASSWORD="$(synthetic_secret)"
      export VALTALLY_TEST_DISPATCHER_DB_PASSWORD="$(synthetic_secret)"
      probe() { printf '%s' "$marker"; }
      e2e() { printf '%s' "$marker"; }
      assert_probe /health/ready '200 {"status":"ready"}'
    ) 2>&1
  )" || status=$?
  (( status != 0 )) || fail "credential-bearing failure diagnostic did not fail"
  [[ "$diagnostic" != *"$marker"* ]] \
    || fail "a credential-bearing failure diagnostic was displayed"
}

verify_example_compose_capsule_fixture() (
  local fixture_root capsule arguments_file helper_definition compose_definition status=0
  local -a arguments=()
  fixture_root="$(mktemp -d /tmp/valtally-example-compose-capsule.XXXXXX)"
  capsule="$fixture_root/capsule"
  arguments_file="$fixture_root/arguments"
  trap 'command rm -rf -- "$fixture_root"' EXIT
  mkdir "$capsule"
  : >"$capsule/compose.configured.yaml"
  : >"$capsule/.env.example"
  printf '%s\n' \
    '#!/usr/bin/env bash' \
    'set -eu' \
    '[[ -z "${COMPOSE_FILE+x}${COMPOSE_ENV_FILES+x}${COMPOSE_PROJECT_NAME+x}" ]] || exit 81' \
    '[[ -z "${VALTALLY_RUNTIME_DB_PASSWORD+x}${VALTALLY_APP_MASTER_KEY+x}" ]] || exit 82' \
    'printf "%s\0" "$@" >"$VERIFY_FIXTURE_OBSERVATION"' \
    >"$fixture_root/docker"
  chmod 700 "$fixture_root/docker"

  export COMPOSE_FILE="$fixture_root/hostile-compose.yaml"
  export COMPOSE_ENV_FILES="$fixture_root/hostile.env"
  export COMPOSE_PROJECT_NAME='synthetic-hostile-project'
  export VALTALLY_RUNTIME_DB_PASSWORD="$(synthetic_secret)"
  export VALTALLY_APP_MASTER_KEY="$(synthetic_app_master_key)"
  export VERIFY_FIXTURE_OBSERVATION="$arguments_file"
  PATH="$fixture_root:$PATH" compose_without_ambient_env \
    --file "$capsule/compose.configured.yaml" \
    --env-file "$capsule/.env.example" \
    --project-directory "$capsule" \
    config --quiet >/dev/null 2>&1 \
    || status=$?
  (( status == 0 )) \
    || fail "the example Compose negative inherited ambient configuration"
  mapfile -d '' -t arguments <"$arguments_file"
  [[ "${arguments[*]}" == \
    "compose --file $capsule/compose.configured.yaml --env-file $capsule/.env.example --project-directory $capsule config --quiet" ]] \
    || fail "the example Compose negative did not pin both committed files"

  helper_definition="$(declare -f compose_without_ambient_env)"
  [[ "$helper_definition" == *'VALTALLY_'* && "$helper_definition" == *'COMPOSE_'* ]] \
    || fail "the example Compose helper does not isolate every relevant ambient name"
  compose_definition="$(declare -f check_compose)"
  [[ "$compose_definition" == \
    *'materialize_candidate_tree "$REPO_ROOT"'*\
*'compose_without_ambient_env --file "$VERIFY_SOURCE_CAPSULE/compose.configured.yaml"'*\
*'--env-file "$VERIFY_SOURCE_CAPSULE/.env.example"'*\
*'--project-directory "$VERIFY_SOURCE_CAPSULE"'*\
*'remove_registered_private_path "$VERIFY_SOURCE_CAPSULE_ROOT"'* ]] \
    || fail "the real example negative is not bound to a cleaned committed capsule"
  [[ "$compose_definition" != *'--env-file .env.example'* ]] \
    || fail "the real example negative still reads a working-tree example"
)

# A verification run exports its own synthetic configuration, and a shell variable
# outranks an --env-file entry. Dropping those variables is what makes a check about
# the committed example rather than about the environment that happens to be running.
compose_without_ambient_env() {
  local -a cleared=()
  local name
  while IFS= read -r name; do
    cleared+=(-u "$name")
  done < <(
    env | sed -n \
      -e 's/^\(VALTALLY_[A-Za-z0-9_]*\)=.*/\1/p' \
      -e 's/^\(COMPOSE_[A-Za-z0-9_]*\)=.*/\1/p'
  )
  env "${cleared[@]}" docker compose "$@"
}

verify_required_app_master_key_fixture() (
  local status=0
  compose_env
  unset VALTALLY_APP_MASTER_KEY
  verified_compose config --quiet >/dev/null 2>&1 || status=$?
  (( status != 0 )) \
    || fail "the Compose definition accepted test database credentials without an app key"
)

psql_value() {
  e2e exec -T postgres psql --username "$VALTALLY_POSTGRES_SUPERUSER" \
    --dbname valtally --tuples-only --no-align --command "$1"
}

check_compose() {
  local E2E_LOG_CAPTURE='' LAST_CAPTURE_OUTPUT=''
  local -a E2E_LOG_LABELS=()
  verify_cleanup_failure_fixture
  verify_failed_check_cleanup_fixture
  verify_required_app_master_key_fixture
  verify_unconditional_credential_fixture
  verify_name_only_docker_env_fixture
  verify_unconditional_runtime_settings_fixture
  verify_compose_file_isolation_fixture
  verify_explicit_compose_env_fixture
  verify_failure_diagnostic_privacy_fixture
  materialize_candidate_tree "$REPO_ROOT" \
    || fail "could not materialize the committed example configuration"
  build_toolchain
  compose_env
  claim_compose_project "$E2E_PROJECT" \
    || fail "could not claim the deployment Compose project"
  prepare_owned_image_build "$APP_IMAGE" \
    || fail "could not claim the application image tag"

  local expected_migrations
  expected_migrations="$(toolchain_run node --input-type=module -e '
    import { loadMigrationCatalog } from "./apps/server/src/migration/catalog.ts";
    console.log((await loadMigrationCatalog("apps/server/migrations")).length);
  ')"

  # Before anything is built or started: the example configuration a new operator
  # copies must refuse to produce a deployment at all, rather than produce one
  # protected by three passwords that are printed in this repository.
  log "the shipped example configuration cannot start a deployment"
  local example_output example_status=0
  example_output="$(
    compose_without_ambient_env --file "$VERIFY_SOURCE_CAPSULE/compose.configured.yaml" \
      --env-file "$VERIFY_SOURCE_CAPSULE/.env.example" \
      --project-directory "$VERIFY_SOURCE_CAPSULE" \
      config --quiet 2>&1
  )" \
    || example_status=$?
  (( example_status != 0 )) || fail "an unedited .env.example produced a startable configuration"
  local required
  for required in VALTALLY_POSTGRES_SUPERUSER_PASSWORD VALTALLY_MIGRATION_DB_PASSWORD \
                  VALTALLY_RUNTIME_DB_PASSWORD VALTALLY_APP_MASTER_KEY; do
    [[ "$example_output" == *"$required"* ]] \
      || fail "the example configuration did not name the missing $required"
  done
  [[ "$example_output" == *docs/operations/configuration.md* ]] \
    || fail "the example configuration did not point at the operator reference"
  remove_registered_private_path "$VERIFY_SOURCE_CAPSULE_ROOT" \
    || fail "committed example configuration capsule cleanup failed"
  VERIFY_PRIVATE_DIRECTORY=''
  VERIFY_SOURCE_CAPSULE=''
  VERIFY_SOURCE_CAPSULE_ROOT=''
  VERIFY_SOURCE_INVENTORY=''

  log "building the release image"
  e2e build >&2
  record_owned_image "$APP_IMAGE" || fail "could not record the application image"

  log "the release image contains only hosted import assets and excludes the standalone agent"
  run_owned_container local-parser-artifact --rm --network none --read-only \
    --entrypoint node "$APP_IMAGE" -e '
      const fs = require("node:fs");
      const excluded = [
        "/workspace/apps/server/dist/agent/valtally/scripts",
        "/workspace/apps/server/src",
        "/workspace/apps/server/.agent",
        "/opt/valtally"
      ];
      if (excluded.some(path => fs.existsSync(path))) process.exit(42);
      const root = "/workspace/apps/agent";
      const expected = new Set([
        "src/valtally/scripts/problem-details.ts",
        "src/valtally/scripts/import-runner.ts",
        "src/valtally/scripts/import-bridge.js",
        "src/valtally/scripts/import-data.ts",
        "src/valtally/scripts/easyfinance.ts",
        "src/valtally/scripts/easyfinance-limits.ts",
        "src/valtally/scripts/migration.ts",
        ".agent/valtally/references/import-runner.md"
      ].map(path => `${root}/${path}`));
      function inspect(path) {
        const stat = fs.lstatSync(path);
        if (stat.isDirectory()) {
          if (![...expected].some(file => file.startsWith(`${path}/`))) process.exit(42);
          for (const name of fs.readdirSync(path)) inspect(`${path}/${name}`);
        } else if (!stat.isFile() || !expected.delete(path)) {
          process.exit(42);
        }
      }
      inspect(root);
      if (expected.size !== 0) process.exit(42);
    ' || fail "the release image contains unexpected or missing agent artifacts"

  log "PostgreSQL stays unhealthy until final TCP initialization completes"
  create_registered_private_directory blocked-init-logs \
    || fail "could not create the blocked-initialization log directory"
  BLOCKED_INIT_LOG_DIR="$VERIFY_PRIVATE_DIRECTORY"
  create_registered_private_directory blocked-init-script \
    || fail "could not create the blocked-initialization script directory"
  BLOCKED_INIT_SCRIPT_DIR="$VERIFY_PRIVATE_DIRECTORY"
  create_registered_private_directory blocked-init-barrier \
    || fail "could not create the blocked-initialization barrier directory"
  BLOCKED_INIT_BARRIER_DIR="$VERIFY_PRIVATE_DIRECTORY"
  local blocked_init_status=0
  capture_invocation blocked-final-init verify_blocked_final_init || blocked_init_status=$?
  if (( blocked_init_status != 0 )); then
    require_private_verifier_capture "$LAST_CAPTURE_OUTPUT" || exit 1
    printf '%s\n' "$LAST_CAPTURE_OUTPUT" >&2
  fi
  case "$blocked_init_status" in
    0) ;;
    31) fail "PostgreSQL became healthy before final initialization completed" ;;
    32) fail "a dependent service started before final PostgreSQL initialization" ;;
    34) fail "two PostgreSQL health attempts were not observed during blocked initialization" ;;
    35) fail "the executed initialization script is sourced from an other-writable directory" ;;
    23) fail "blocked final-initialization teardown failed" ;;
    *) fail "the blocked final-initialization Compose check failed (exit $blocked_init_status)" ;;
  esac
  remove_registered_private_path "$BLOCKED_INIT_SCRIPT_DIR" \
    || fail "blocked-initialization script cleanup failed"
  BLOCKED_INIT_SCRIPT_DIR=''
  remove_registered_private_path "$BLOCKED_INIT_BARRIER_DIR" \
    || fail "blocked-initialization barrier cleanup failed"
  BLOCKED_INIT_BARRIER_DIR=''
  # This phase runs a complete deployment of its own. Its service logs are scanned under
  # their own labels, so a later phase's output can never stand in for them.
  local blocked_service
  for blocked_service in postgres migrate app; do
    append_capture "blocked-final-init-${blocked_service}-logs" \
      "$(<"$BLOCKED_INIT_LOG_DIR/${blocked_service}.log")"
    assert_label_contains "blocked-final-init-${blocked_service}-logs" "${blocked_service}-1"
  done
  remove_registered_private_path "$BLOCKED_INIT_LOG_DIR" \
    || fail "blocked-initialization log cleanup failed"
  BLOCKED_INIT_LOG_DIR=''

  log "a serving process stays out of rotation until the known schema is applied"
  e2e up --no-build -d --wait postgres >&2
  e2e up --no-build -d --no-deps app >&2
  await_probe /health/live '200 {"status":"live"}'
  assert_probe /health/ready '503 {"status":"not_ready","reason":"schema_uninitialized"}'

  log "the application artifact runs as a non-root user"
  local uid
  uid="$(e2e exec -T app id -u | tr -d '[:space:]')"
  [[ "$uid" != 0 ]] || fail "the application container runs as root"

  log "readiness follows the migration, applied by the same artifact"
  capture_invocation manual-migrate e2e run --pull never --rm --no-deps migrate \
    || fail "the manual migration invocation failed"
  await_probe /health/ready '200 {"status":"ready"}'

  log "a fresh host reaches a ready deployment from the shipped definition alone"
  capture_invocation before-fresh-start-services e2e logs --no-color \
    || fail "could not capture service logs before the fresh-host check"
  reset_claimed_project "$E2E_PROJECT" \
    || fail "fresh-host reset did not teardown and reclaim the Compose project"
  # Keep the current artifact behind a second invocation-owned tag before moving the
  # application tag. Cleanup can then remove tags it claimed instead of deleting a
  # content ID that another host tag may also use.
  local stale_image_id fresh_start_status=0 fresh_image_id
  assert_owned_image "$APP_IMAGE" || fail "the application image lost ownership"
  prepare_owned_image_build "$VERIFY_APP_HOLD_IMAGE" \
    || fail "could not claim the application holding tag"
  docker image tag "$APP_IMAGE" "$VERIFY_APP_HOLD_IMAGE"
  record_owned_image "$VERIFY_APP_HOLD_IMAGE" \
    || fail "could not record the application holding tag"
  assert_owned_image "$TOOLCHAIN_IMAGE" || fail "the toolchain image lost ownership"
  prepare_owned_image_build "$APP_IMAGE" \
    || fail "the application image changed before the replacement fixture"
  docker image tag "$TOOLCHAIN_IMAGE" "$APP_IMAGE"
  record_owned_image "$APP_IMAGE" \
    || fail "could not record the incompatible application tag"
  stale_image_id="$(docker image inspect --format '{{.Id}}' "$APP_IMAGE")"
  prepare_owned_image_build "$APP_IMAGE" \
    || fail "the incompatible application tag changed before startup"
  capture_invocation source-build-fresh-start e2e_building_up -d --wait \
    || fresh_start_status=$?
  if (( fresh_start_status != 0 )); then
    require_private_verifier_capture "$E2E_LOG_CAPTURE" || exit 1
    printf '%s\n' "$LAST_CAPTURE_OUTPUT" >&2
    fail "ordinary Compose startup did not replace an incompatible application image"
  fi
  record_owned_image "$APP_IMAGE" || fail "could not record the rebuilt application image"
  fresh_image_id="$(docker image inspect --format '{{.Id}}' "$APP_IMAGE")"
  [[ "$fresh_image_id" != "$stale_image_id" ]] \
    || fail "ordinary Compose startup reused an incompatible application image"
  remove_owned_image "$VERIFY_APP_HOLD_IMAGE" \
    || fail "the application holding tag could not be removed"
  assert_probe /health/ready '200 {"status":"ready"}'
  local published
  published="$(e2e port app 8080)"
  [[ "$published" =~ ^127\.0\.0\.1:[1-9][0-9]*$ ]] \
    || fail "the application is not published on an assigned loopback port"

  log "a restart neither reapplies nor forks the recorded history"
  local before after app_id shutdown
  before="$(psql_value 'SELECT version, name, checksum, applied_at FROM public.schema_migrations ORDER BY version')"
  [[ "$(psql_value 'SELECT count(*) FROM public.schema_migrations')" == "$expected_migrations" ]] \
    || fail "the ledger does not hold exactly the artifact migrations"
  app_id="$(e2e ps -q app)"
  e2e stop app >&2
  shutdown="$(docker inspect -f '{{.State.ExitCode}}' "$app_id")"
  [[ "$shutdown" == 0 ]] || fail "the application did not stop cleanly on SIGTERM (exit $shutdown)"
  e2e up --no-build -d --wait >&2
  after="$(psql_value 'SELECT version, name, checksum, applied_at FROM public.schema_migrations ORDER BY version')"
  [[ "$before" == "$after" ]] || fail "restarting the deployment changed the recorded schema history"
  assert_probe /health/ready '200 {"status":"ready"}'

  log "two starters racing an empty database produce one applied history"
  capture_invocation before-race-services e2e logs --no-color \
    || fail "could not capture service logs before the migration race"
  reset_claimed_project "$E2E_PROJECT" \
    || fail "migration-race reset did not teardown and reclaim the Compose project"
  e2e up --no-build -d --wait postgres >&2
  local left right left_status=0 right_status=0 race_capture_dir
  create_race_capture_directory || fail "could not create the migration-race capture directory"
  race_capture_dir="$RACE_CAPTURE_DIR"
  e2e run --pull never --rm --no-deps migrate >"$race_capture_dir/left" 2>&1 &
  left=$!
  e2e run --pull never --rm --no-deps migrate >"$race_capture_dir/right" 2>&1 &
  right=$!
  wait "$left" || left_status=$?
  wait "$right" || right_status=$?
  append_capture race-migrate-left "$(<"$race_capture_dir/left")"
  append_capture race-migrate-right "$(<"$race_capture_dir/right")"
  remove_registered_private_file "$race_capture_dir" "$race_capture_dir/left" \
    || fail "left migration-race capture cleanup failed"
  remove_registered_private_file "$race_capture_dir" "$race_capture_dir/right" \
    || fail "right migration-race capture cleanup failed"
  remove_registered_private_path "$race_capture_dir" \
    || fail "migration-race capture cleanup failed"
  RACE_CAPTURE_DIR=''
  (( left_status == 0 && right_status == 0 )) \
    || fail "a concurrent migration failed (exits $left_status and $right_status)"
  [[ "$(psql_value 'SELECT count(*) FROM public.schema_migrations')" == "$expected_migrations" ]] \
    || fail "concurrent migration did not leave exactly the artifact migrations"

  log "invalid configuration fails closed without disclosing the value"
  local output status=0 VALTALLY_DATABASE_URL=amqp://not-a-postgres-url
  export VALTALLY_DATABASE_URL
  capture_invocation invalid-app \
    e2e run --pull never --rm --no-deps --env VALTALLY_DATABASE_URL app \
    || status=$?
  output="$LAST_CAPTURE_OUTPUT"
  (( status != 0 )) || fail "the application started with an invalid database URL"
  [[ "$output" == *VALTALLY_DATABASE_URL* ]] || fail "the configuration failure did not name the variable"
  [[ "$output" != *not-a-postgres-url* ]] || fail "the configuration failure echoed the offending value"

  log "every service log reached the credential scan"
  local final_logs_status=0 final_stop_status=0 shutdown_logs_status=0
  capture_invocation final-services e2e logs --no-color \
    || final_logs_status=$?
  capture_invocation stop-final-services e2e stop \
    || final_stop_status=$?
  capture_invocation final-services-after-shutdown e2e logs --no-color \
    || shutdown_logs_status=$?
  local -a expected_capture_labels=(
    blocked-final-init
    blocked-final-init-postgres-logs
    blocked-final-init-migrate-logs
    blocked-final-init-app-logs
    manual-migrate
    before-fresh-start-services
    source-build-fresh-start
    before-race-services
    race-migrate-left
    race-migrate-right
    invalid-app
    final-services
    stop-final-services
    final-services-after-shutdown
  )
  assert_capture_labels "${expected_capture_labels[@]}"
  verify_capture_privacy_fixture
  local logs="$E2E_LOG_CAPTURE"
  require_private_verifier_capture "$logs"
  if (( final_logs_status != 0 || final_stop_status != 0 || shutdown_logs_status != 0 )); then
    printf '%s\n' "$logs" >&2
    fail "final service shutdown evidence failed after privacy-safe capture"
  fi
  local source
  for source in postgres migrate app; do
    [[ "$logs" == *"${source}-1"* ]] \
      || fail "no log output from the $source service reached the credential scan"
  done

  log "no synthetic credential reached a container log"
  printf 'credential scan covered invocations: %s\n' "${E2E_LOG_LABELS[*]}"

  teardown_project "$E2E_PROJECT"
}

find_unpinned_dockerfile_references() {
  awk '
    /^[[:space:]]*#[[:space:]]*syntax[[:space:]]*=/ {
      reference = $0
      sub(/^[[:space:]]*#[[:space:]]*syntax[[:space:]]*=[[:space:]]*/, "", reference)
      if (reference !~ /@sha256:/) printf "%s:%d: %s\n", FILENAME, FNR, $0
    }
    /^[[:space:]]*FROM[[:space:]]/ {
      if (!($2 in stage) && $2 !~ /@sha256:/) printf "%s:%d: %s\n", FILENAME, FNR, $0
      for (i = 2; i < NF; i++) if (toupper($i) == "AS") stage[$(i + 1)] = 1
    }
  ' "$@"
}

verify_build_context_privacy_fixture() (
  # A dotenv secret is as likely to sit beside a package as at the repository root, so
  # both placements are proven, not just the one the ignore file happens to spell.
  local -a fixtures=(
    ".env.valtally-verify-${RUN_ID}"
    "apps/server/.env.valtally-verify-${RUN_ID}"
    "apps/server/valtally-verify-${RUN_ID}.env"
  )
  local fixture marker marker_file output_dir build_output status=0
  for fixture in "${fixtures[@]}"; do
    [[ ! -e "$fixture" ]] || fail "build-context privacy fixture path already exists"
  done
  marker_file="$(mktemp /tmp/valtally-build-context-marker.XXXXXX)"
  output_dir="$(mktemp -d /tmp/valtally-build-context.XXXXXX)"
  trap 'rm -f -- "${fixtures[@]}" "$marker_file"; rm -rf -- "$output_dir"' EXIT

  marker="$(synthetic_secret)"
  for fixture in "${fixtures[@]}"; do
    printf '%s\n' "$marker" >"$fixture"
  done
  printf '%s\n' "$marker" >"$marker_file"
  build_output="$(
    docker build --no-cache --output "type=local,dest=$output_dir" -f - . 2>&1 <<'DOCKERFILE'
FROM scratch
COPY . /
DOCKERFILE
  )" || status=$?
  require_private_capture "$build_output" "$marker" || exit 1
  if (( status != 0 )); then
    printf '%s\n' "$build_output" >&2
    fail "could not inspect the documented Docker build context"
  fi
  if grep -R -F -q -f "$marker_file" "$output_dir"; then
    fail "a supported dotenv secret reached the Docker build context"
  fi
)

# Runs exactly the procedure the operator reference documents and inspects only the
# resulting mode. No dotenv file is ever read.
verify_documented_env_mode() (
  local probe_dir produced_mode
  probe_dir="$(mktemp -d /tmp/valtally-env-mode.XXXXXX)"
  trap 'rm -rf -- "$probe_dir"' EXIT
  ( umask 077 && cp .env.example "$probe_dir/.env" && chmod 600 "$probe_dir/.env" )
  produced_mode="$(stat -c '%a' "$probe_dir/.env")"
  [[ "$produced_mode" == 600 ]] \
    || fail "the documented .env procedure produced mode $produced_mode, expected 600"
)

# Demonstrates the shell rule the assertion in check_reproducible depends on. Its own
# stderr is discarded by the caller, because the leak it demonstrates is real.
capture_canary() {
  local escaped captured
  escaped="$( { printf 'diagnostic' >&2; } )"
  captured="$( { printf 'diagnostic' >&2; } 2>&1 )"
  [[ -z "$escaped" && "$captured" == diagnostic ]]
}

# ---------------------------------------------------------------------------
# Real browser
# ---------------------------------------------------------------------------

# The accessible bootstrap, sign-in, and sign-out flow, exercised in a real browser
# against the deployed artifact. The browser joins the application container's network
# namespace so it reaches the deployment over loopback: that is the only origin a
# browser treats as trustworthy without TLS, and therefore the only one under which the
# `__Host-` credential cookies this release depends on are accepted at all.
check_browser() {
  local E2E_LOG_CAPTURE='' LAST_CAPTURE_OUTPUT=''
  local -a E2E_LOG_LABELS=()
  local setup_secret app_container e2e_status=0
  build_toolchain
  build_browser
  compose_env
  claim_compose_project "$E2E_PROJECT" \
    || fail "could not claim the browser Compose project"
  prepare_owned_image_build "$APP_IMAGE" \
    || fail "could not claim the browser application image tag"

  log "starting the deployment the browser will be pointed at"
  e2e_building_up -d --wait >&2
  record_owned_image "$APP_IMAGE" || fail "could not record the browser application image"

  # Exactly the operator procedure documented in docs/operations/configuration.md. The
  # value is never echoed, and it is added to the credential scan below so that a leak
  # into any service log fails this check rather than going unnoticed.
  setup_secret="$(e2e exec -T app cat /run/valtally/setup-secret)"
  setup_secret="${setup_secret//[$'\r\n']/}"
  [[ ${#setup_secret} -ge 40 ]] \
    || fail "the documented setup-secret retrieval produced nothing usable"
  export VALTALLY_E2E_SETUP_SECRET="$setup_secret"

  app_container="$(e2e ps -q app)"
  [[ -n "$app_container" ]] || fail "the application container is not running"

  log "running the accessible bootstrap, sign-in, and sign-out flow"
  capture_invocation browser-e2e browser_run \
    --network "container:${app_container}" \
    --env VALTALLY_E2E_SETUP_SECRET \
    -- pnpm --filter @valtally/web exec playwright test \
    || e2e_status=$?
  local e2e_output="$LAST_CAPTURE_OUTPUT"

  capture_invocation browser-services e2e logs --no-color || true
  capture_invocation browser-stop e2e stop || true
  assert_capture_labels browser-e2e browser-services browser-stop
  verify_capture_privacy_fixture
  require_private_verifier_capture "$E2E_LOG_CAPTURE"
  require_private_capture "$E2E_LOG_CAPTURE" "$setup_secret" \
    || fail "the one-time setup secret reached captured output"

  if (( e2e_status != 0 )); then
    printf '%s\n' "$E2E_LOG_CAPTURE" >&2
    fail "the browser flow failed after privacy-safe capture"
  fi
  printf '%s\n' "$e2e_output"

  log "no service worker is registered anywhere in the shipped shell"
  local registration
  registration="$(
    grep -RIl -e 'serviceWorker' -e 'workbox' apps/web/src apps/web/index.html || true
  )"
  [[ -z "$registration" ]] \
    || fail "the shell registers a service worker, which no M0 step owns:"$'\n'"$registration"

  teardown_project "$E2E_PROJECT"
}

# ---------------------------------------------------------------------------
# Public contract
# ---------------------------------------------------------------------------

CONTRACT_DOCUMENT="openapi/valtally-v1.json"
CONTRACT_CLIENT="apps/web/src/api/generated"
CONTRACT_HELPER="apps/agent/src/valtally/scripts"

# True when all committed artifacts are byte-identical to the reference copy.
contract_artifacts_match() {
  local reference="$1"
  cmp -s "$reference/valtally-v1.json" "$CONTRACT_DOCUMENT" \
    && diff -r "$reference/generated" "$CONTRACT_CLIENT" >/dev/null 2>&1 \
    && cmp -s "$reference/validators.js" "$CONTRACT_HELPER/validators.js" \
    && cmp -s "$reference/validators.d.ts" "$CONTRACT_HELPER/validators.d.ts"
}

restore_contract_artifacts() {
  [[ -n "$CONTRACT_BACKUP_DIR" ]] || return 0
  local backup="$CONTRACT_BACKUP_DIR" restore_status=0 step_status=0
  if [[ -d "$backup/before" ]]; then
    cp "$backup/before/valtally-v1.json" "$CONTRACT_DOCUMENT" || step_status=$?
    (( step_status == 0 || restore_status != 0 )) || restore_status=$step_status
    step_status=0
    rm -rf -- "$CONTRACT_CLIENT" || step_status=$?
    (( step_status == 0 || restore_status != 0 )) || restore_status=$step_status
    step_status=0
    cp -r "$backup/before/generated" "$CONTRACT_CLIENT" || step_status=$?
    (( step_status == 0 || restore_status != 0 )) || restore_status=$step_status
    step_status=0
  fi
  for artifact in validators.js validators.d.ts; do
    if [[ -f "$backup/before/$artifact" ]]; then
      cp "$backup/before/$artifact" "$CONTRACT_HELPER/$artifact" || step_status=$?
      (( step_status == 0 || restore_status != 0 )) || restore_status=$step_status
      step_status=0
    fi
  done
  rm -rf -- "$backup" || step_status=$?
  (( step_status == 0 || restore_status != 0 )) || restore_status=$step_status
  (( restore_status != 0 )) || CONTRACT_BACKUP_DIR=''
  return "$restore_status"
}

# Regenerates the public contract and its client from the server's own route
# definitions and proves the committed artifacts are exactly what the generators
# produce. Neither artifact is ever written by hand, so any difference is drift.
check_contract() {
  build_toolchain

  CONTRACT_BACKUP_DIR="$(mktemp -d /tmp/valtally-contract.XXXXXX)"
  mkdir -p "$CONTRACT_BACKUP_DIR/before"
  cp "$CONTRACT_DOCUMENT" "$CONTRACT_BACKUP_DIR/before/valtally-v1.json"
  cp -r "$CONTRACT_CLIENT" "$CONTRACT_BACKUP_DIR/before/generated"
  cp "$CONTRACT_HELPER/validators.js" "$CONTRACT_HELPER/validators.d.ts" "$CONTRACT_BACKUP_DIR/before/"

  log "regenerating the contract from the compiled server"
  toolchain_run pnpm --filter @valtally/server run build >&2
  toolchain_run node apps/server/scripts/emit-openapi.js "$CONTRACT_DOCUMENT" >&2

  log "regenerating the client from the committed contract"
  toolchain_run pnpm --filter @valtally/web exec orval >&2
  toolchain_run node apps/agent/scripts/generate-validators.js >&2
  toolchain_run pnpm exec prettier --write "$CONTRACT_HELPER/validators.js" "$CONTRACT_HELPER/validators.d.ts" >&2

  log "checking the committed artifacts against what the generators produce"
  if ! contract_artifacts_match "$CONTRACT_BACKUP_DIR/before"; then
    diff -u "$CONTRACT_BACKUP_DIR/before/valtally-v1.json" "$CONTRACT_DOCUMENT" >&2 || true
    diff -r "$CONTRACT_BACKUP_DIR/before/generated" "$CONTRACT_CLIENT" >&2 || true
    diff -u "$CONTRACT_BACKUP_DIR/before/validators.js" "$CONTRACT_HELPER/validators.js" >&2 || true
    diff -u "$CONTRACT_BACKUP_DIR/before/validators.d.ts" "$CONTRACT_HELPER/validators.d.ts" >&2 || true
    fail "the committed contract artifacts are not what the generators produce"
  fi

  # A drift gate that cannot fail is not a gate. Editing a generated artifact by hand
  # must be rejected, so the same comparison is run against a deliberately edited copy.
  log "checking that a hand-edited artifact is rejected"
  printf '\n' >>"$CONTRACT_DOCUMENT"
  if contract_artifacts_match "$CONTRACT_BACKUP_DIR/before"; then
    restore_contract_artifacts
    fail "an edited OpenAPI document was not detected as drift"
  fi
  cp "$CONTRACT_BACKUP_DIR/before/valtally-v1.json" "$CONTRACT_DOCUMENT"

  printf '// hand edit\n' >>"$CONTRACT_CLIENT/valtally.ts"
  if contract_artifacts_match "$CONTRACT_BACKUP_DIR/before"; then
    restore_contract_artifacts
    fail "an edited generated client was not detected as drift"
  fi

  cp "$CONTRACT_BACKUP_DIR/before/generated/valtally.ts" "$CONTRACT_CLIENT/valtally.ts"
  printf '// hand edit\n' >>"$CONTRACT_HELPER/validators.js"
  if contract_artifacts_match "$CONTRACT_BACKUP_DIR/before"; then
    restore_contract_artifacts
    fail "an edited helper validator was not detected as drift"
  fi

  restore_contract_artifacts
}

# ---------------------------------------------------------------------------
# Message catalogs
# ---------------------------------------------------------------------------

CATALOGS="locales"

restore_catalogs() {
  [[ -n "$CATALOG_BACKUP_DIR" ]] || return 0
  local backup="$CATALOG_BACKUP_DIR" restore_status=0 step_status=0
  if [[ -d "$backup/before" ]]; then
    rm -rf -- "$CATALOGS" || step_status=$?
    (( step_status == 0 || restore_status != 0 )) || restore_status=$step_status
    step_status=0
    cp -r "$backup/before/locales" "$CATALOGS" || step_status=$?
    (( step_status == 0 || restore_status != 0 )) || restore_status=$step_status
    step_status=0
  fi
  rm -rf -- "$backup" || step_status=$?
  (( step_status == 0 || restore_status != 0 )) || restore_status=$step_status
  (( restore_status != 0 )) || CATALOG_BACKUP_DIR=''
  return "$restore_status"
}

# True when every catalog on disk is byte-identical to the reference copy.
catalogs_match() {
  diff -r "$1/locales" "$CATALOGS" >/dev/null 2>&1
}

# The identifier the runtime transform generates for a message and the identifier
# extraction writes into the catalog must come from one rule. If they ever diverge, the
# catalog is keyed by identifiers no component asks for and every message silently falls
# back to English, which no test of a single side could notice.
identifier_patterns_agree() {
  [[ -n "$1" && "$1" == "$2" ]]
}

check_i18n() {
  build_toolchain

  log "checking that the runtime transform and extraction generate one identifier"
  local from_transform from_extraction
  from_transform="$(
    sed -n "s/.*idInterpolationPattern: '\([^']*\)'.*/\1/p" apps/web/vite.config.ts
  )"
  from_extraction="$(
    sed -n "s/.*--id-interpolation-pattern '\([^']*\)'.*/\1/p" apps/web/package.json
  )"
  identifier_patterns_agree "$from_transform" "$from_extraction" \
    || fail "the message identifier pattern is not stated identically in both places"

  # The same rule, proven against the two ways it has to fail.
  if identifier_patterns_agree '[sha512:contenthash:base64:6]' '[sha512:contenthash:base64:10]'
  then
    fail "the identifier-pattern rule accepted two different patterns"
  fi
  if identifier_patterns_agree '' ''; then
    fail "the identifier-pattern rule accepted a pattern it could not read"
  fi

  CATALOG_BACKUP_DIR="$(mktemp -d /tmp/valtally-catalogs.XXXXXX)"
  mkdir -p "$CATALOG_BACKUP_DIR/before"
  cp -r "$CATALOGS" "$CATALOG_BACKUP_DIR/before/locales"

  log "re-extracting the source catalog and recompiling every locale"
  toolchain_run pnpm run i18n:write >&2

  log "checking the committed catalogs against what the generators produce"
  if ! catalogs_match "$CATALOG_BACKUP_DIR/before"; then
    diff -r "$CATALOG_BACKUP_DIR/before/locales" "$CATALOGS" >&2 || true
    fail "the committed message catalogs are not what the generators produce"
  fi

  # A drift gate that cannot fail is not a gate, so the comparison is run again against
  # a deliberately edited copy of each kind of catalog this repository commits.
  log "checking that a hand-edited catalog is rejected"
  printf '\n' >>"$CATALOGS/web/en.json"
  if catalogs_match "$CATALOG_BACKUP_DIR/before"; then
    restore_catalogs
    fail "an edited source catalog was not detected as drift"
  fi
  cp "$CATALOG_BACKUP_DIR/before/locales/web/en.json" "$CATALOGS/web/en.json"

  printf '\n' >>"$CATALOGS/compiled/en-XB.json"
  if catalogs_match "$CATALOG_BACKUP_DIR/before"; then
    restore_catalogs
    fail "an edited compiled catalog was not detected as drift"
  fi

  restore_catalogs

  log "checking that every compiled catalog stays outside the initial bundle"
  toolchain_run node apps/web/src/i18n/lazy-catalog-output.ts >&2
}

# Every dependency decision the living plan records, checked against the dimensions
# AGENTS.md requires of one: naming an artifact is not a decision, and the dimension a
# note omits is reliably the one that turns out to matter. Anything the deployment
# ships, or that determines what ships, additionally states its supply chain and its
# upgrade cost.
incomplete_dependency_notes() {
  awk '
    /\*\*[^*]+ decisions\.\*\*/ {
      inside = 1
      shipped = ($0 ~ /[Dd]eployed image and build-tool/)
      next
    }
    /^- 2026/ { inside = 0 }
    inside && /^  - `/ {
      name = $0
      sub(/^  - `/, "", name)
      sub(/`.*/, "", name)
      missing = ""
      if ($0 !~ /Alternative/) missing = missing " alternatives"
      if ($0 !~ /Footprint/) missing = missing " footprint"
      if ($0 !~ /[Ll]icen/) missing = missing " license"
      if ($0 !~ /[Ss]ecurity/) missing = missing " security"
      if ($0 !~ /cost/) missing = missing " cost"
      if ($0 !~ /[Rr]emoval/) missing = missing " removal-path"
      if (shipped && $0 !~ /supply chain/) missing = missing " supply-chain"
      if (shipped && $0 !~ /[Uu]pgrade cost/) missing = missing " upgrade-cost"
      if (missing != "") printf "%s:%s\n", name, missing
    }
  ' "$1"
}

# Proves the rule above rejects a note that omits a dimension AGENTS.md requires, run
# against a synthetic note rather than against the living plan. A subshell with a trap,
# so a failing rule leaves no scratch file behind either.
verify_dependency_note_fixture() (
  local fixture rejected
  fixture="$(mktemp /tmp/valtally-notes.XXXXXX)"
  trap 'rm -f -- "$fixture"' EXIT
  printf '%s\n' \
    '- 2026-01-01: **Example dependency decisions.**' \
    '  - `example` 1.0.0 — Alternatives considered: none. Footprint: one package. Licence: MIT. Security and supply chain: none. Runtime and upgrade cost: none.' \
    >"$fixture"
  rejected="$(incomplete_dependency_notes "$fixture")"
  [[ "$rejected" == 'example: removal-path' ]] \
    || fail "the dependency-decision rule did not reject a note missing its removal path"
)

check_architecture() {
  log "checking that repository consumers and workers extend the cumulative tenancy inventory"
  local VALTALLY_COMPOSE_MODEL
  build_toolchain
  VALTALLY_COMPOSE_MODEL="$(
    verified_compose config --no-interpolate --no-path-resolution --format json
  )"
  export VALTALLY_COMPOSE_MODEL
  toolchain_run --env VALTALLY_COMPOSE_MODEL -- \
    node --test scripts/verify-tenancy-conformance.test.js
  toolchain_run --env VALTALLY_COMPOSE_MODEL -- node scripts/verify-tenancy-conformance.js
}

dispose_scanner_files() {
  local file step_status=0 status=0
  for file in "$@"; do
    remove_registered_private_file "$SCANNER_WORK_DIR" "$file" || step_status=$?
    (( step_status == 0 || status != 0 )) || status=$step_status
    step_status=0
  done
  return "$status"
}

run_scanner_report_parser() {
  local scanner_root="$1" parser_stderr="$2"
  shift 2
  toolchain_run --volume "$scanner_root:/scan:ro" -- "$@" 2>"$parser_stderr"
}

consume_scanner_report() {
  local action="$1" stem="$2" policy="${3-}" expected_artifact="${4-}"
  shift 4 || true
  local report="$SCANNER_WORK_DIR/${stem}.json"
  local stdout="$SCANNER_WORK_DIR/${stem}.stdout"
  local stderr="$SCANNER_WORK_DIR/${stem}.stderr"
  local parser_stderr="$SCANNER_WORK_DIR/${stem}.parser.stderr"
  local summary='' parser_diagnostic='' parse_status=0 cleanup_status=0
  local safe_parser_diagnostic='scanner report validation failed'
  local -a parser=(node scripts/verify-delivery-quality.js scan "$action" "/scan/${stem}.json")
  [[ -z "$policy" ]] || parser+=("$policy")
  [[ -z "$expected_artifact" ]] || parser+=("$expected_artifact")

  capture_private_output summary \
    run_scanner_report_parser "$SCANNER_WORK_DIR" "$parser_stderr" "${parser[@]}" \
    || parse_status=$?
  [[ ! -f "$parser_stderr" ]] || parser_diagnostic="$(<"$parser_stderr")"
  case "$parser_diagnostic" in
    'delivery-quality: scanner report could not be read'|\
    'delivery-quality: scanner report schema is not recognized'|\
    'delivery-quality: scanner report artifact is not recognized'|\
    'delivery-quality: scanner report result is invalid'|\
    'delivery-quality: scanner vulnerability entry is invalid'|\
    'delivery-quality: scanner secret entry is invalid'|\
    'delivery-quality: scanner report lacks required coverage'|\
    'delivery-quality: secret exception has no current finding'|\
    'delivery-quality: private secret scanner canary was not detected'|\
    'delivery-quality: filesystem scan policy failed'|\
    'delivery-quality: container scan policy failed')
      safe_parser_diagnostic="${parser_diagnostic#delivery-quality: }"
      ;;
  esac
  dispose_scanner_files "$report" "$stdout" "$stderr" "$parser_stderr" "$@" \
    || cleanup_status=$?
  (( cleanup_status == 0 )) || return "$cleanup_status"
  [[ -z "$summary" ]] || printf '%s\n' "$summary"
  if (( parse_status != 0 )); then
    printf 'verify: %s\n' "$safe_parser_diagnostic" >&2
    return "$parse_status"
  fi
}

verify_private_secret_scanner_canary() {
  local canary_root marker scan_status=0 consume_status=0 cleanup_status=0
  create_registered_private_directory scanner-canary \
    || fail "could not create the private scanner canary directory"
  canary_root="$VERIFY_PRIVATE_DIRECTORY"
  marker="AKIA$(new_invocation_nonce | cut -c1-16 | tr '[:lower:]' '[:upper:]')"
  printf '%s\n' "$marker" >"$canary_root/detector-input.txt"
  chmod 600 "$canary_root/detector-input.txt"

  scanner_run "$canary_root:/canary:ro" \
    --config /scan/empty-config.yaml \
    filesystem \
    --cache-dir /scan/cache \
    --quiet \
    --scanners secret \
    --ignorefile /scan/empty.ignore \
    --format json \
    --output /scan/secret-canary.json \
    /canary \
    >"$SCANNER_WORK_DIR/secret-canary.stdout" \
    2>"$SCANNER_WORK_DIR/secret-canary.stderr" \
    || scan_status=$?
  if (( scan_status == 0 )); then
    consume_scanner_report secret-canary secret-canary '' '' || consume_status=$?
  else
    dispose_scanner_files \
      "$SCANNER_WORK_DIR/secret-canary.json" \
      "$SCANNER_WORK_DIR/secret-canary.stdout" \
      "$SCANNER_WORK_DIR/secret-canary.stderr" \
      "$SCANNER_WORK_DIR/secret-canary.parser.stderr" \
      || consume_status=$?
  fi
  remove_registered_private_path "$canary_root" || cleanup_status=$?
  (( cleanup_status == 0 )) || fail "private scanner canary cleanup failed"
  (( scan_status == 0 )) || fail "private secret scanner canary execution failed"
  (( consume_status == 0 )) || fail "private secret scanner canary was not detected"
}

release_image_runtime_probe() {
  local image_id="$1"
  shift
  [[ "$image_id" =~ ^sha256:[0-9a-f]{64}$ ]] \
    || verify_harness_diagnostic 'release image probe identity is invalid' \
    || return $?
  run_owned_container release-artifact --rm --network none --read-only \
    "$@" \
    --entrypoint node \
    "$image_id" \
    -e '
      const { lstatSync } = require("node:fs");
      const forbidden = [
        "/usr/local/lib/node_modules/npm",
        "/usr/local/lib/node_modules/corepack",
        "/usr/local/bin/npm",
        "/usr/local/bin/npx",
        "/usr/local/bin/corepack",
        "/usr/local/bin/yarn",
        "/usr/local/bin/yarnpkg",
        "/opt/yarn-v1.22.22",
      ];
      for (const candidate of forbidden) {
        try {
          lstatSync(candidate);
          process.exit(42);
        } catch (error) {
          if (!error || error.code !== "ENOENT") process.exit(43);
        }
      }
    '
}

verify_release_image_runtime() {
  local image_tag="$1" release_image_id release_probe_output=''
  local release_probe_status=0 fixture_root npm_fixture_file yarn_fixture_file cleanup_status=0
  assert_owned_image "$image_tag" \
    || fail "the release image lost its exact ownership record before probing"
  release_image_id="${VERIFY_CLAIMED_IMAGE_IDS["$image_tag"]-}"
  [[ "$release_image_id" =~ ^sha256:[0-9a-f]{64}$ ]] \
    || fail "the recorded release image identity is invalid"

  capture_private_output release_probe_output \
    release_image_runtime_probe "$release_image_id" \
    || release_probe_status=$?
  (( release_probe_status == 0 )) \
    || fail "the exact release image retained a build-only package manager"
  [[ -z "$release_probe_output" ]] \
    || fail "the exact release image probe produced unexpected output"

  create_registered_private_directory release-artifact-negative \
    || fail "could not create the private release-artifact mutation"
  fixture_root="$VERIFY_PRIVATE_DIRECTORY"
  npm_fixture_file="$fixture_root/npm"
  yarn_fixture_file="$fixture_root/yarn"
  : >"$npm_fixture_file"
  : >"$yarn_fixture_file"
  chmod 600 "$npm_fixture_file" "$yarn_fixture_file"
  release_probe_status=0
  release_probe_output=''
  capture_private_output release_probe_output \
    release_image_runtime_probe "$release_image_id" \
      --mount "type=bind,src=$npm_fixture_file,dst=/usr/local/bin/npm,readonly" \
    || release_probe_status=$?
  (( release_probe_status == 42 )) \
    || fail "the exact release image probe accepted a reintroduced npm shim"
  [[ -z "$release_probe_output" ]] \
    || fail "the release-artifact mutation probe produced unexpected output"

  release_probe_status=0
  release_probe_output=''
  capture_private_output release_probe_output \
    release_image_runtime_probe "$release_image_id" \
      --mount "type=bind,src=$yarn_fixture_file,dst=/usr/local/bin/yarn,readonly" \
    || release_probe_status=$?
  (( release_probe_status == 42 )) \
    || fail "the exact release image probe accepted a reintroduced Yarn shim"
  [[ -z "$release_probe_output" ]] \
    || fail "the release-artifact Yarn mutation probe produced unexpected output"

  remove_registered_private_file "$fixture_root" "$npm_fixture_file" || cleanup_status=$?
  remove_registered_private_file "$fixture_root" "$yarn_fixture_file" || cleanup_status=$?
  (( cleanup_status == 0 )) || fail "release-artifact mutation cleanup failed"
  remove_registered_private_path "$fixture_root" || cleanup_status=$?
  (( cleanup_status == 0 )) || fail "release-artifact mutation root cleanup failed"
}

check_supply_chain() {
  local prefetch_status=0 filesystem_status=0 container_status=0 cleanup_status=0
  build_toolchain
  materialize_candidate_tree "$REPO_ROOT" \
    || fail "could not materialize the exact committed candidate tree"
  build_scanner

  create_registered_private_directory scanner \
    || fail "could not create the private scanner workspace"
  SCANNER_WORK_DIR="$VERIFY_PRIVATE_DIRECTORY"
  mkdir -m 700 "$SCANNER_WORK_DIR/cache" "$SCANNER_WORK_DIR/home"
  : >"$SCANNER_WORK_DIR/empty-config.yaml"
  : >"$SCANNER_WORK_DIR/empty.ignore"
  chmod 600 "$SCANNER_WORK_DIR/empty-config.yaml" "$SCANNER_WORK_DIR/empty.ignore"

  log "prefetching scanner data without a repository mount"
  scanner_prefetch \
    --config /scan/empty-config.yaml \
    image \
    --cache-dir /scan/cache \
    --download-db-only \
    >"$SCANNER_WORK_DIR/prefetch.stdout" \
    2>"$SCANNER_WORK_DIR/prefetch.stderr" \
    || prefetch_status=$?
  dispose_scanner_files \
    "$SCANNER_WORK_DIR/prefetch.stdout" "$SCANNER_WORK_DIR/prefetch.stderr" \
    || fail "scanner prefetch output cleanup failed"
  (( prefetch_status == 0 )) || fail "scanner database prefetch failed"

  log "proving the private secret scanner class is active"
  verify_private_secret_scanner_canary

  log "scanning the exact committed dependency and source capsule"
  scanner_run "$VERIFY_SOURCE_CAPSULE:/snapshot:ro" \
    --config /scan/empty-config.yaml \
    filesystem \
    --cache-dir /scan/cache \
    --skip-db-update \
    --quiet \
    --scanners vuln,secret \
    --ignore-unfixed \
    --ignorefile /scan/empty.ignore \
    --skip-dirs /snapshot/apps/web/dist \
    --format json \
    --output /scan/filesystem.json \
    /snapshot \
    >"$SCANNER_WORK_DIR/filesystem.stdout" \
    2>"$SCANNER_WORK_DIR/filesystem.stderr" \
    || filesystem_status=$?
  if (( filesystem_status == 0 )); then
    consume_scanner_report filesystem filesystem '' '' \
      || fail "filesystem scanner report was rejected"
  else
    dispose_scanner_files \
      "$SCANNER_WORK_DIR/filesystem.json" \
      "$SCANNER_WORK_DIR/filesystem.stdout" \
      "$SCANNER_WORK_DIR/filesystem.stderr" \
      "$SCANNER_WORK_DIR/filesystem.parser.stderr" \
      || fail "filesystem scanner output cleanup failed"
    fail "filesystem scanner execution failed"
  fi

  log "building the scanned release image from the exact committed capsule"
  prepare_owned_image_build "$VERIFY_SCAN_IMAGE" \
    || fail "could not claim the scanned release image tag"
  docker build \
    --label "$VERIFY_OWNERSHIP_LABEL=$VERIFY_OWNERSHIP_TOKEN" \
    --target release \
    -f "$VERIFY_SOURCE_CAPSULE/docker/Dockerfile" \
    -t "$VERIFY_SCAN_IMAGE" "$VERIFY_SOURCE_CAPSULE" >&2
  record_owned_image "$VERIFY_SCAN_IMAGE" \
    || fail "could not record the scanned release image"
  log "probing the exact release image without network or writable root access"
  verify_release_image_runtime "$VERIFY_SCAN_IMAGE"
  docker image save --output "$SCANNER_WORK_DIR/release-image.tar" "$VERIFY_SCAN_IMAGE"

  log "scanning the saved release image without mounting the Docker socket"
  scanner_run '' \
    --config /scan/empty-config.yaml \
    image \
    --cache-dir /scan/cache \
    --skip-db-update \
    --offline-scan \
    --quiet \
    --input /scan/release-image.tar \
    --scanners vuln,secret \
    --ignore-unfixed \
    --ignorefile /scan/empty.ignore \
    --format json \
    --output /scan/container.json \
    >"$SCANNER_WORK_DIR/container.stdout" \
    2>"$SCANNER_WORK_DIR/container.stderr" \
    || container_status=$?
  if (( container_status == 0 )); then
    consume_scanner_report \
      container container scripts/trivy-image-secret-exceptions.json '' \
      "$SCANNER_WORK_DIR/release-image.tar" \
      || fail "container scanner report was rejected"
  else
    dispose_scanner_files \
      "$SCANNER_WORK_DIR/container.json" \
      "$SCANNER_WORK_DIR/container.stdout" \
      "$SCANNER_WORK_DIR/container.stderr" \
      "$SCANNER_WORK_DIR/container.parser.stderr" \
      "$SCANNER_WORK_DIR/release-image.tar" \
      || fail "container scanner output cleanup failed"
    fail "container scanner execution failed"
  fi

  remove_registered_private_path "$SCANNER_WORK_DIR" || cleanup_status=$?
  (( cleanup_status == 0 )) || fail "scanner workspace cleanup failed"
  SCANNER_WORK_DIR=''
  remove_registered_private_path "$VERIFY_SOURCE_CAPSULE_ROOT" || cleanup_status=$?
  (( cleanup_status == 0 )) || fail "candidate capsule cleanup failed"
  VERIFY_SOURCE_CAPSULE=''
  VERIFY_SOURCE_CAPSULE_ROOT=''
}

check_metrics() {
  local VALTALLY_PREVIOUS_BASELINE=''
  build_toolchain
  toolchain_run pnpm run build >&2

  resolve_trusted_file_anchor "$REPO_ROOT" docs/engineering/delivery-baseline.json \
    || fail "delivery baseline trusted history is invalid"
  if [[ "$VERIFY_TRUSTED_FILE_ANCHOR" != "$VERIFY_CANDIDATE_COMMIT" ]]; then
    read_trusted_file_at_anchor "$REPO_ROOT" docs/engineering/delivery-baseline.json \
      || fail "delivery baseline trusted content is unavailable"
    VALTALLY_PREVIOUS_BASELINE="$VERIFY_TRUSTED_FILE_CONTENT"
  fi
  export VALTALLY_PREVIOUS_BASELINE
  toolchain_run --env VALTALLY_PREVIOUS_BASELINE -- \
    node scripts/verify-delivery-quality.js metrics check
}

collect_agent_eval_git_evidence() {
  local manifest
  capture_private_output manifest \
    toolchain_run node scripts/verify-delivery-quality.js agent-eval manifest
  collect_agent_eval_git_evidence_from_manifest \
    "$REPO_ROOT" "$VERIFY_CANDIDATE_COMMIT" "$manifest" \
    || fail "agent-eval Git evidence could not be collected safely"
}

check_agent_eval() {
  local VALTALLY_EVAL_CHANGED_PATHS_ENCODED='hex-v1:' VALTALLY_EVAL_GIT_EVIDENCE
  local VALTALLY_EVAL_PARENT_BASELINE_PRESENT=0 VALTALLY_EVAL_POLICY_BOOTSTRAP=0
  local VALTALLY_EVAL_POLICY_TRANSITION=0
  build_toolchain
  collect_agent_eval_git_evidence
  VALTALLY_EVAL_GIT_EVIDENCE="$VERIFY_EVAL_GIT_EVIDENCE"
  resolve_trusted_file_anchor "$REPO_ROOT" evals/agent/policy-anchor.json \
    || fail "agent-eval policy anchor trusted history is invalid"
  if [[ "$VERIFY_TRUSTED_FILE_ANCHOR" != "$VERIFY_CANDIDATE_COMMIT" ]]; then
    VALTALLY_EVAL_PARENT_BASELINE_PRESENT=1
  else
    VALTALLY_EVAL_POLICY_BOOTSTRAP=1
    resolve_trusted_file_anchor "$REPO_ROOT" evals/agent/baseline-report.json
    VALTALLY_EVAL_PARENT_BASELINE_PRESENT=1
  fi
  resolve_trusted_file_anchor "$REPO_ROOT" evals/agent/policy-epoch-3.json \
    || fail "agent-eval policy epoch 3 trusted history is invalid"
  if [[ "$VERIFY_TRUSTED_FILE_ANCHOR" == "$VERIFY_CANDIDATE_COMMIT" ]]; then
    VALTALLY_EVAL_POLICY_TRANSITION=1
    resolve_trusted_file_anchor "$REPO_ROOT" evals/agent/policy-anchor.json \
      || fail "agent-eval epoch-2 transition anchor is invalid"
  fi
  read_changed_paths_since_trusted_anchor "$REPO_ROOT" "$VERIFY_CANDIDATE_COMMIT" \
    || fail "agent-eval trusted comparison range is invalid"
  VALTALLY_EVAL_CHANGED_PATHS_ENCODED="$VERIFY_TRUSTED_CHANGED_PATHS_ENCODED"
  export VALTALLY_EVAL_CHANGED_PATHS_ENCODED VALTALLY_EVAL_GIT_EVIDENCE
  export VALTALLY_EVAL_PARENT_BASELINE_PRESENT VALTALLY_EVAL_POLICY_BOOTSTRAP
  export VALTALLY_EVAL_POLICY_TRANSITION
  toolchain_run \
    --env VALTALLY_EVAL_CHANGED_PATHS_ENCODED \
    --env VALTALLY_EVAL_GIT_EVIDENCE \
    --env VALTALLY_EVAL_PARENT_BASELINE_PRESENT \
    --env VALTALLY_EVAL_POLICY_BOOTSTRAP \
    --env VALTALLY_EVAL_POLICY_TRANSITION \
    -- \
    node scripts/verify-delivery-quality.js agent-eval check
}

check_reproducible() {
  log "checking that every configuration variable the server reads is documented"
  # An operator can only set what the reference names. Reading both sides here means the
  # code and its documentation cannot drift apart without this check noticing.
  local variable undocumented=''
  while read -r variable; do
    grep -Fq "$variable" docs/operations/configuration.md || undocumented+=" $variable"
  done < <(grep -hoE 'VALTALLY_[A-Z0-9_]+' apps/server/src/config.ts | sort -u)
  [[ -z "$undocumented" ]] \
    || fail "the operator reference documents no such configuration variable:$undocumented"

  log "checking that the documented setup-secret retrieval matches what the image provides"
  local secret_path secret_directory
  secret_path="$(
    sed -n "s/^export const DEFAULT_SETUP_SECRET_PATH = '\(.*\)';$/\1/p" apps/server/src/config.ts
  )"
  [[ -n "$secret_path" ]] || fail "the default setup-secret path could not be read from config"
  secret_directory="${secret_path%/*}"
  grep -Fq "$secret_path" docs/operations/configuration.md \
    || fail "the operator reference does not name the setup-secret file: $secret_path"
  grep -Fq "$secret_directory" docker/Dockerfile \
    || fail "the image does not create the directory the setup secret is written to"
  # The retrieval procedure has to be a command an operator can run, not a description.
  grep -Fq "docker compose --file compose.configured.yaml exec app cat $secret_path" docs/operations/configuration.md \
    || fail "the operator reference states no runnable setup-secret retrieval command"

  log "checking that operator wording matches the shipped role and example configuration"
  local configuration_text
  configuration_text="$(tr -s '[:space:]' ' ' <docs/operations/configuration.md)"
  [[ "$configuration_text" == \
    *'no database or schema ownership, `CREATE` privilege, or DDL authority'* ]] \
    || fail "runtime-role documentation does not state its exact authority boundary"
  grep -Fq 'has empty password fields.' .gitignore \
    || fail "the ignore rule does not describe the example password fields accurately"

  log "checking that the documented .env procedure creates an owner-only file"
  local wording
  for wording in 'umask 077' 'chmod 600' '0600'; do
    grep -Fq "$wording" docs/operations/configuration.md \
      || fail "the operator reference does not state the .env creation step: $wording"
  done
  verify_documented_env_mode

  log "checking that the dependency-decision rule rejects an incomplete note"
  verify_dependency_note_fixture

  log "checking that every deployed image and build tool has a decision note"
  # AGENTS.md requires a recorded decision for anything shipped. The base image, the
  # database image, the build frontend, and the package manager are all shipped or all
  # determine what ships, so the dependency reference has to account for each by name.
  local shipped
  for shipped in node:24-bookworm-slim postgres:17-alpine docker/dockerfile corepack aquasec/trivy; do
    grep -Fq -- "$shipped" docs/engineering/dependencies.md \
      || fail "the dependency reference records no dependency decision covering $shipped"
  done

  # Naming the artifact is not the requirement; AGENTS.md asks for a decision, and a
  # decision that omits a dimension is the one that turns out to matter later.
  local incomplete
  incomplete="$(incomplete_dependency_notes docs/engineering/dependencies.md)"
  [[ -z "$incomplete" ]] \
    || fail "a dependency decision is missing dimensions:"$'\n'"$incomplete"

  log "checking that first-run provisioning closes both statement-log paths"
  # A password reaches PostgreSQL as a statement. Successful statements and failing
  # statements are logged through different settings, so suppressing one is not enough.
  local suppression
  for suppression in "log_statement = 'none'" "log_min_error_statement"; do
    grep -Fq -- "$suppression" docker/postgres/passwords.sql \
      || fail "first-run password provisioning does not set $suppression"
  done

  log "checking that the supported database name is not caller-configurable"
  # One value cannot safely be both a PostgreSQL identifier and a URI path segment: the
  # grammars disagree, so a reserved character can provision one name while a client
  # parses another. The supported deployment fixes the name instead of validating it
  # twice. First-run SQL keeps its identifier quoting regardless.
  ! grep -Fq 'VALTALLY_POSTGRES_DB' compose.yaml compose.configured.yaml \
    || fail "a Compose manifest still interpolates a caller-supplied database name"

  log "checking that every host prerequisite the repository induces is documented"
  # Whatever in this repository demands something of the host must say so in the
  # operator reference. The requirement and its documentation cannot drift apart,
  # because the same check reads both.
  local requirement construct source_file
  while IFS='|' read -r construct source_file requirement; do
    grep -Fq -- "$construct" "$source_file" || continue
    grep -Fq -- "$requirement" docs/operations/configuration.md \
      || fail "$source_file requires '$construct' but the operator reference omits: $requirement"
  done <<'REQUIREMENTS'
pull_policy: build|compose.yaml|Docker Compose v2
# syntax=|docker/Dockerfile|BuildKit
REQUIREMENTS

  log "checking that every supported dotenv secret name is ignored by Git"
  # The same name set the Docker context excludes, proven at the root and nested, so a
  # secret cannot reach a commit through a spelling the ignore file happens to omit.
  local ignored_path
  for ignored_path in .env .env.local .env.production apps/server/.env \
                      apps/server/.env.local apps/server/valtally.env valtally.env; do
    git check-ignore -q -- "$ignored_path" \
      || fail "a supported dotenv secret name is not ignored by Git: $ignored_path"
  done
  ! git check-ignore -q -- .env.example \
    || fail "the tracked example configuration is ignored by Git"

  log "checking that every externally pulled image is pinned by digest"
  local unpinned
  unpinned="$(
    # A FROM that names an earlier stage, and the single image this repository builds
    # itself, are produced here rather than pulled; everything else must be a digest.
    find_unpinned_dockerfile_references docker/Dockerfile
    awk '
      /^[[:space:]]*image:[[:space:]]/ {
        if ($2 !~ /@sha256:/ && $2 !~ /VALTALLY_IMAGE/) printf "%s:%d: %s\n", FILENAME, FNR, $0
      }
    ' compose.yaml compose.configured.yaml
  )"
  [[ -n "$unpinned" ]] && fail "image reference is not pinned by digest:"$'\n'"$unpinned"

  local tag_only_syntax_result
  tag_only_syntax_result="$(
    printf '%s\n' '# syntax=docker/dockerfile:1' \
      | find_unpinned_dockerfile_references -
  )"
  [[ "$tag_only_syntax_result" == *'# syntax=docker/dockerfile:1'* ]] \
    || fail "tag-only Dockerfile syntax negative fixture was not rejected"

  log "checking that captured command output carries its own diagnostics"
  # A redirection written after the closing parenthesis applies to the assignment, not
  # to the command inside it, so diagnostics escape the capture, reach the terminal
  # unscanned, and are missing from the evidence a failure needs. This canary states
  # the shell rule the assertion below depends on.
  capture_canary 2>/dev/null \
    || fail "the command-substitution capture canary does not hold on this shell"
  local escape_pattern escaping
  # Assembled from two literals so this rule cannot match its own source line.
  escape_pattern=')"'" 2>&1"
  escaping="$(grep -n -F -- "$escape_pattern" scripts/verify.sh || true)"
  [[ -z "$escaping" ]] \
    || fail "a captured command lets its diagnostics escape the capture:"$'\n'"$escaping"

  log "checking that supported dotenv secrets cannot enter the build context"
  verify_build_context_privacy_fixture

  log "checking that the lockfile is in sync with the manifests"
  build_toolchain
  toolchain_run pnpm install --frozen-lockfile --lockfile-only >/dev/null

  log "checking whitespace integrity of the working tree"
  git diff --check
}

check_clean_tree() {
  local VALTALLY_GIT_STATUS
  build_toolchain
  VALTALLY_GIT_STATUS="$(git status --porcelain=v1 --untracked-files=all)"
  export VALTALLY_GIT_STATUS
  toolchain_run --env VALTALLY_GIT_STATUS -- \
    node scripts/verify-delivery-quality.js clean-tree
}

# ---------------------------------------------------------------------------

usage() { printf 'usage: scripts/verify.sh [--list] [smoke | github-ci | --full | --since <revision> | check ...]\n\ndefault: smoke (120 seconds maximum)\ngithub-ci: explicit minimal CI profile (30 seconds maximum)\nregistered checks: %s\noptional diagnostics: metrics agent-eval\n' "${CHECKS[*]}"; }

main() {
  case "${1-}" in
    -h|--help) usage; return 0 ;;
  esac
  select_verification_checks "$REPO_ROOT" "$@" || return $?
  log "selected checks: ${VERIFY_SELECTED_CHECKS[*]}"
  require_command docker
  require_command git
  capture_candidate_tree "$REPO_ROOT" || fail "could not capture the exact candidate tree"
  docker compose version >/dev/null 2>&1 || fail "docker compose is required"
  # docker/Dockerfile pins a BuildKit frontend and compose.yaml builds through it, so
  # the legacy builder cannot produce this artifact at all.
  docker buildx version >/dev/null 2>&1 || fail "BuildKit (docker buildx) is required"

  local check_name name
  for name in "${VERIFY_SELECTED_CHECKS[@]}"; do
    log "check: $name"
    check_name="check_${name//-/_}"
    "$check_name"
  done
  log "verification complete: ${VERIFY_SELECTED_CHECKS[*]}"
}

main "$@"
