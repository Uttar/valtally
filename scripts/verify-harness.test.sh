#!/usr/bin/env bash

set -Eeuo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=scripts/verify-harness-lib.sh
source "$SCRIPT_DIR/verify-harness-lib.sh"

test_fail() {
  printf 'verify-harness.test: %s\n' "$1" >&2
  exit 1
}

expect_failure() {
  local status=0
  "$@" >/dev/null 2>&1 || status=$?
  (( status != 0 )) || test_fail "expected command to fail"
}

expect_failure_diagnostic() {
  local expected="$1" diagnostic_file="$2" status=0
  shift 2
  "$@" >/dev/null 2>"$diagnostic_file" || status=$?
  (( status != 0 )) || test_fail "expected command to fail with: $expected"
  grep -Fxq "verify: $expected" "$diagnostic_file" \
    || test_fail "failure did not emit the expected diagnostic: $expected"
}

test_invocations_with_one_attribution_are_unique() (
  initialize_invocation_identity shared-attribution
  local first="$VERIFY_INVOCATION_ID"
  initialize_invocation_identity shared-attribution
  local second="$VERIFY_INVOCATION_ID"

  [[ "$first" == shared-attribution-* ]] || test_fail "first identity lost attribution"
  [[ "$second" == shared-attribution-* ]] || test_fail "second identity lost attribution"
  [[ "$first" != "$second" ]] || test_fail "invocations reused a Docker identity"
)

test_invalid_attribution_fails_before_identity_creation() (
  expect_failure initialize_invocation_identity '../unsafe attribution'
  [[ -z "${VERIFY_INVOCATION_ID-}" ]] || test_fail "invalid attribution created an identity"
)

test_foreign_project_collision_never_runs_compose_down() (
  local -a calls=()
  docker() {
    calls+=("$*")
    if [[ "$1 $2" == 'ps -a' ]]; then
      printf 'foreign-project-resource\n'
    fi
    return 0
  }

  initialize_invocation_identity project-collision
  expect_failure claim_compose_project "$VERIFY_INTEGRATION_PROJECT"
  local call
  for call in "${calls[@]}"; do
    [[ "$call" != *' compose '* && "$call" != *' down'* ]] \
      || test_fail "project collision triggered cleanup"
  done
)

test_reused_project_claim_rechecks_absence_before_mutation() (
  local collision=0
  local -a calls=()
  docker() {
    calls+=("$*")
    if (( collision == 1 )) && [[ "$1 $2" == 'ps -a' ]]; then
      printf 'foreign-project-resource\n'
    fi
    return 0
  }

  initialize_invocation_identity repeated-project-claim
  claim_compose_project "$VERIFY_E2E_PROJECT"
  collision=1
  expect_failure claim_compose_project "$VERIFY_E2E_PROJECT"
  local call
  for call in "${calls[@]}"; do
    [[ "$call" != *' compose '* && "$call" != *' down'* ]] \
      || test_fail "reused project collision triggered cleanup"
  done
)

test_foreign_image_collision_never_builds_tags_or_removes() (
  local -a calls=()
  local image_id='sha256:dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd'
  docker() {
    calls+=("$*")
    if [[ "$1 $2" == 'image ls' ]]; then
      printf '%s\t%s\n' "$VERIFY_APP_IMAGE" "$image_id"
      return 0
    fi
    return 0
  }

  initialize_invocation_identity image-collision
  expect_failure prepare_owned_image_build "$VERIFY_APP_IMAGE"
  local call
  for call in "${calls[@]}"; do
    [[ "$call" != *' build'* && "$call" != *' tag'* && "$call" != *' rm'* ]] \
      || test_fail "image collision mutated the pre-existing tag"
  done
)

test_image_and_container_inventory_errors_never_establish_claims() (
  local diagnostic_file image_ref ran=0
  diagnostic_file="$(mktemp /tmp/valtally-docker-inventory-diagnostic.XXXXXX)"
  trap 'rm -f -- "$diagnostic_file"' EXIT
  image_ref='synthetic-query-error:fixture'
  docker() {
    if [[ "$1 $2" == 'image inspect' || "$1 $2" == 'image ls' \
      || "$1 $2" == 'container inspect' || "$1 $2" == 'container ls' ]]; then
      return 47
    fi
    [[ "$1" != run ]] || ran=1
    return 0
  }

  initialize_invocation_identity inventory-error
  expect_failure_diagnostic \
    'verification image inventory query failed' "$diagnostic_file" \
    prepare_owned_image_build "$image_ref"
  [[ -z "${VERIFY_CLAIMED_IMAGE_TAGS[$image_ref]+present}" ]] \
    || test_fail "failed image inventory established an ownership claim"

  : >"$diagnostic_file"
  expect_failure_diagnostic \
    'standalone container inventory query failed' "$diagnostic_file" \
    run_owned_container toolchain --rm synthetic-image true
  (( ran == 0 )) || test_fail "failed container inventory reached docker run"
  (( ${#VERIFY_STANDALONE_CONTAINERS[@]} == 0 )) \
    || test_fail "failed container inventory established an ownership claim"
)

test_owned_image_identity_does_not_depend_on_a_caller_tag_variable() (
  local image_ref='synthetic-owned-image:fixture'
  local image_id='sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
  local removed=0
  docker() {
    if [[ "$1 $2" == 'image ls' ]]; then
      (( removed == 0 )) || return 0
      printf '%s\t%s\n' "$image_ref" "$image_id"
      return 0
    fi
    if [[ "$1 $2" == 'image rm' ]]; then
      removed=1
      return 0
    fi
    return 0
  }

  initialize_invocation_identity owned-image
  VERIFY_CLAIMED_IMAGE_TAGS["$image_ref"]="$VERIFY_OWNERSHIP_TOKEN"
  VERIFY_CLAIMED_IMAGE_IDS["$image_ref"]="$image_id"
  assert_owned_image "$image_ref"
  remove_owned_image "$image_ref"
  (( removed == 1 )) || test_fail "owned image tag was not removed"
)

test_direct_image_cleanup_recovers_after_post_build_inventory_failure() (
  local diagnostic_file image_ref phase='prepare' removed=0
  local image_id='sha256:1212121212121212121212121212121212121212121212121212121212121212'
  diagnostic_file="$(mktemp /tmp/valtally-direct-image-recovery.XXXXXX)"
  trap 'rm -f -- "$diagnostic_file"' EXIT
  image_ref='synthetic-direct-recovery:fixture'
  docker() {
    if [[ "$1 $2" == 'image ls' ]]; then
      case "$phase" in
        prepare) return 0 ;;
        post-build) return 67 ;;
        cleanup)
          (( removed == 1 )) || printf '%s\t%s\n' "$image_ref" "$image_id"
          return 0
          ;;
      esac
    fi
    if [[ "$1 $2" == 'image inspect' ]]; then
      printf '%s|%s|<no value>\n' "$image_id" "$VERIFY_OWNERSHIP_TOKEN"
      return 0
    fi
    if [[ "$1 $2" == 'image rm' ]]; then
      removed=1
      return 0
    fi
    return 0
  }

  initialize_invocation_identity direct-image-recovery
  prepare_owned_image_build "$image_ref"
  phase='post-build'
  expect_failure_diagnostic \
    'verification image inventory query failed' "$diagnostic_file" \
    record_owned_image "$image_ref"
  phase='cleanup'
  remove_owned_image "$image_ref" \
    || test_fail "direct image ownership was not recovered for cleanup"
  (( removed == 1 )) || test_fail "recovered direct image was not removed"
  [[ -z "${VERIFY_CLAIMED_IMAGE_TAGS[$image_ref]+present}" ]] \
    || test_fail "recovered direct image retained its claim after cleanup"
)

test_compose_image_cleanup_recovers_after_post_build_inventory_failure() (
  local diagnostic_file image_ref phase='prepare' removed=0
  local image_id='sha256:3434343434343434343434343434343434343434343434343434343434343434'
  diagnostic_file="$(mktemp /tmp/valtally-compose-image-recovery.XXXXXX)"
  trap 'rm -f -- "$diagnostic_file"' EXIT
  image_ref='synthetic-compose-recovery:fixture'
  docker() {
    if [[ "$1 $2" == 'image ls' ]]; then
      case "$phase" in
        prepare) return 0 ;;
        post-build) return 69 ;;
        cleanup)
          (( removed == 1 )) || printf '%s\t%s\n' "$image_ref" "$image_id"
          return 0
          ;;
      esac
    fi
    if [[ "$1 $2" == 'image inspect' ]]; then
      printf '%s|<no value>|%s\n' "$image_id" "$VERIFY_E2E_PROJECT"
      return 0
    fi
    if [[ "$1 $2" == 'image rm' ]]; then
      removed=1
      return 0
    fi
    return 0
  }

  initialize_invocation_identity compose-image-recovery
  claim_compose_project "$VERIFY_E2E_PROJECT"
  prepare_owned_image_build "$image_ref"
  phase='post-build'
  expect_failure_diagnostic \
    'verification image inventory query failed' "$diagnostic_file" \
    record_owned_image "$image_ref"
  phase='cleanup'
  remove_owned_image "$image_ref" \
    || test_fail "Compose image ownership was not recovered for cleanup"
  (( removed == 1 )) || test_fail "recovered Compose image was not removed"
  [[ -z "${VERIFY_CLAIMED_IMAGE_TAGS[$image_ref]+present}" ]] \
    || test_fail "recovered Compose image retained its claim after cleanup"
)

test_post_build_recovery_retains_a_foreign_image() (
  local diagnostic_file image_ref phase='prepare' removed=0
  local image_id='sha256:5656565656565656565656565656565656565656565656565656565656565656'
  diagnostic_file="$(mktemp /tmp/valtally-foreign-image-recovery.XXXXXX)"
  trap 'rm -f -- "$diagnostic_file"' EXIT
  image_ref='synthetic-foreign-recovery:fixture'
  docker() {
    if [[ "$1 $2" == 'image ls' ]]; then
      case "$phase" in
        prepare) return 0 ;;
        post-build) return 71 ;;
        cleanup) printf '%s\t%s\n' "$image_ref" "$image_id"; return 0 ;;
      esac
    fi
    if [[ "$1 $2" == 'image inspect' ]]; then
      printf '%s|foreign-owner|foreign-project\n' "$image_id"
      return 0
    fi
    [[ "$1 $2" != 'image rm' ]] || removed=1
    return 0
  }

  initialize_invocation_identity foreign-image-recovery
  prepare_owned_image_build "$image_ref"
  phase='post-build'
  expect_failure_diagnostic \
    'verification image inventory query failed' "$diagnostic_file" \
    record_owned_image "$image_ref"
  phase='cleanup'
  : >"$diagnostic_file"
  expect_failure_diagnostic \
    'refusing to recover image ownership without exact invocation proof' \
    "$diagnostic_file" remove_owned_image "$image_ref"
  (( removed == 0 )) || test_fail "post-build recovery removed a foreign image"
  [[ "${VERIFY_CLAIMED_IMAGE_TAGS[$image_ref]-}" == "$VERIFY_OWNERSHIP_TOKEN" \
    && -z "${VERIFY_CLAIMED_IMAGE_IDS[$image_ref]-}" ]] \
    || test_fail "foreign image recovery discarded the unresolved claim"
)

test_standalone_container_is_named_labeled_and_tracked() (
  local run_arguments=''
  docker() {
    if [[ "$1 $2" == 'container ls' ]]; then
      return 0
    fi
    if [[ "$1" == run ]]; then
      shift
      run_arguments="$*"
    fi
    return 0
  }

  initialize_invocation_identity standalone
  run_owned_container toolchain --rm synthetic-image true
  [[ "$run_arguments" == *"--name valtally-verify-${VERIFY_INVOCATION_ID}-toolchain-1"* ]] \
    || test_fail "standalone container has no invocation-unique name"
  [[ "$run_arguments" == *"--label com.valtally.verify.owner=${VERIFY_OWNERSHIP_TOKEN}"* ]] \
    || test_fail "standalone container has no exact ownership label"
  [[ "$run_arguments" == *"--label com.valtally.verify.attribution=standalone"* ]] \
    || test_fail "standalone container has no human attribution label"
  (( ${#VERIFY_STANDALONE_CONTAINERS[@]} == 1 )) \
    || test_fail "standalone container was not tracked"
)

test_foreign_standalone_container_is_not_removed() (
  local removed=0 container_name container_id
  container_id='eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee'
  docker() {
    if [[ "$1 $2" == 'container ls' ]]; then
      printf '%s\t%s\n' "$container_name" "$container_id"
      return 0
    fi
    if [[ "$1 $2" == 'container inspect' ]]; then
      printf 'foreign-owner\n'
      return 0
    fi
    [[ "$1 $2" != 'rm -f' ]] || removed=1
    return 0
  }

  initialize_invocation_identity cleanup-ownership
  container_name="valtally-verify-${VERIFY_INVOCATION_ID}-toolchain-1"
  VERIFY_STANDALONE_CONTAINERS+=("$container_name")
  VERIFY_CLAIMED_STANDALONE_CONTAINERS["$container_name"]="$VERIFY_OWNERSHIP_TOKEN"
  expect_failure cleanup_owned_standalone_containers
  (( removed == 0 )) || test_fail "cleanup removed a foreign container"
)

test_cleanup_query_errors_retain_image_and_container_claims() (
  local diagnostic_file image_ref container_name image_id
  diagnostic_file="$(mktemp /tmp/valtally-docker-cleanup-diagnostic.XXXXXX)"
  trap 'rm -f -- "$diagnostic_file"' EXIT
  image_ref='synthetic-cleanup-query-error:fixture'
  image_id='sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'
  docker() {
    if [[ "$1 $2" == 'image inspect' || "$1 $2" == 'image ls' \
      || "$1 $2" == 'container inspect' || "$1 $2" == 'container ls' ]]; then
      return 53
    fi
    return 0
  }

  initialize_invocation_identity cleanup-query-error
  container_name="valtally-verify-${VERIFY_INVOCATION_ID}-toolchain-1"
  VERIFY_CLAIMED_IMAGE_TAGS["$image_ref"]="$VERIFY_OWNERSHIP_TOKEN"
  VERIFY_CLAIMED_IMAGE_IDS["$image_ref"]="$image_id"
  VERIFY_STANDALONE_CONTAINERS+=("$container_name")
  VERIFY_CLAIMED_STANDALONE_CONTAINERS["$container_name"]="$VERIFY_OWNERSHIP_TOKEN"

  expect_failure_diagnostic \
    'verification image inventory query failed' "$diagnostic_file" \
    remove_owned_image "$image_ref"
  [[ "${VERIFY_CLAIMED_IMAGE_TAGS[$image_ref]-}" == "$VERIFY_OWNERSHIP_TOKEN" ]] \
    || test_fail "image cleanup query failure discarded its claim"

  : >"$diagnostic_file"
  expect_failure_diagnostic \
    'standalone container inventory query failed' "$diagnostic_file" \
    cleanup_owned_standalone_containers
  [[ " ${VERIFY_STANDALONE_CONTAINERS[*]} " == *" $container_name "* ]] \
    || test_fail "container cleanup query failure discarded its claim"
)

test_cleanup_proves_removed_images_and_containers_are_absent() (
  local diagnostic_file image_ref container_name image_id
  local image_removed=0 container_removed=0
  diagnostic_file="$(mktemp /tmp/valtally-docker-removal-diagnostic.XXXXXX)"
  trap 'rm -f -- "$diagnostic_file"' EXIT
  image_ref='synthetic-remains-after-cleanup:fixture'
  image_id='sha256:cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc'
  docker() {
    if [[ "$1 $2" == 'image inspect' ]]; then
      [[ "${3-}" != --format ]] || printf '%s\n' "$image_id"
      return 0
    fi
    if [[ "$1 $2" == 'image ls' ]]; then
      printf '%s\t%s\n' "$image_ref" "$image_id"
      return 0
    fi
    if [[ "$1 $2" == 'image rm' ]]; then
      image_removed=1
      return 0
    fi
    if [[ "$1 $2" == 'container ls' ]]; then
      printf '%s\t%s\n' \
        "$container_name" 'ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff'
      return 0
    fi
    if [[ "$1 $2" == 'container inspect' ]]; then
      printf '%s\n' "$VERIFY_OWNERSHIP_TOKEN"
      return 0
    fi
    if [[ "$1 $2" == 'rm -f' ]]; then
      container_removed=1
      return 0
    fi
    return 0
  }

  initialize_invocation_identity removal-proof
  container_name="valtally-verify-${VERIFY_INVOCATION_ID}-toolchain-1"
  VERIFY_CLAIMED_IMAGE_TAGS["$image_ref"]="$VERIFY_OWNERSHIP_TOKEN"
  VERIFY_CLAIMED_IMAGE_IDS["$image_ref"]="$image_id"
  VERIFY_STANDALONE_CONTAINERS+=("$container_name")
  VERIFY_CLAIMED_STANDALONE_CONTAINERS["$container_name"]="$VERIFY_OWNERSHIP_TOKEN"

  expect_failure_diagnostic \
    'owned verification image tag remains after cleanup' "$diagnostic_file" \
    remove_owned_image "$image_ref"
  (( image_removed == 1 )) || test_fail "image cleanup fixture did not reach removal"
  [[ "${VERIFY_CLAIMED_IMAGE_TAGS[$image_ref]-}" == "$VERIFY_OWNERSHIP_TOKEN" ]] \
    || test_fail "remaining image lost its ownership claim"

  : >"$diagnostic_file"
  expect_failure_diagnostic \
    'owned standalone container remains after cleanup' "$diagnostic_file" \
    cleanup_owned_standalone_containers
  (( container_removed == 1 )) || test_fail "container cleanup fixture did not reach removal"
  [[ " ${VERIFY_STANDALONE_CONTAINERS[*]} " == *" $container_name "* ]] \
    || test_fail "remaining container lost its ownership claim"
)

test_candidate_capsule_contains_only_the_exact_tracked_tree() (
  local repository marker ambient_attributes diagnostic_file
  repository="$(mktemp -d /tmp/valtally-capsule-repository.XXXXXX)"
  ambient_attributes="$(mktemp /tmp/valtally-capsule-attributes.XXXXXX)"
  diagnostic_file="$(mktemp /tmp/valtally-capsule-diagnostic.XXXXXX)"
  trap 'rm -rf -- "$repository"; rm -f -- "$ambient_attributes" "$diagnostic_file"; cleanup_registered_private_paths >/dev/null 2>&1 || true' EXIT
  git -C "$repository" init --quiet
  git -C "$repository" config user.name 'Valtally verifier'
  git -C "$repository" config user.email 'verifier.invalid@example.invalid'
  git -C "$repository" config core.attributesFile "$ambient_attributes"
  printf '.env\n' >"$repository/.gitignore"
  printf 'archive-ignored.txt export-ignore\narchive-substituted.txt export-subst\n' \
    >"$repository/.gitattributes"
  printf 'ambient-ignored.txt export-ignore\nambient-substituted.txt export-subst\n' \
    >"$ambient_attributes"
  printf 'tracked\n' >"$repository/tracked.txt"
  printf 'archive ignored content\n' >"$repository/archive-ignored.txt"
  printf 'archive literal $Format:%%H$\n' >"$repository/archive-substituted.txt"
  printf 'ambient ignored content\n' >"$repository/ambient-ignored.txt"
  printf 'ambient literal $Format:%%H$\n' >"$repository/ambient-substituted.txt"
  printf '#!/bin/sh\nexit 0\n' >"$repository/executable.sh"
  chmod 755 "$repository/executable.sh"
  ln -s tracked.txt "$repository/tracked-link"
  git -C "$repository" add \
    .gitattributes .gitignore tracked.txt archive-ignored.txt archive-substituted.txt \
    ambient-ignored.txt ambient-substituted.txt executable.sh tracked-link
  git -C "$repository" commit --quiet -m initial
  marker="$(new_invocation_nonce)"
  printf '%s\n' "$marker" >"$repository/.env"

  initialize_invocation_identity source-capsule
  capture_candidate_tree "$repository"
  materialize_candidate_tree "$repository"
  cmp -s "$repository/tracked.txt" "$VERIFY_SOURCE_CAPSULE/tracked.txt" \
    || test_fail "candidate capsule disagrees with its tracked tree"
  for tracked in archive-ignored.txt archive-substituted.txt \
    ambient-ignored.txt ambient-substituted.txt; do
    cmp -s "$repository/$tracked" "$VERIFY_SOURCE_CAPSULE/$tracked" \
      || test_fail "candidate capsule applied archive attributes to $tracked"
  done
  [[ -x "$VERIFY_SOURCE_CAPSULE/executable.sh" ]] \
    || test_fail "candidate capsule lost an executable mode"
  [[ -L "$VERIFY_SOURCE_CAPSULE/tracked-link" \
    && "$(readlink "$VERIFY_SOURCE_CAPSULE/tracked-link")" == tracked.txt ]] \
    || test_fail "candidate capsule lost a tracked symlink"
  [[ ! -e "$VERIFY_SOURCE_CAPSULE/.env" ]] \
    || test_fail "ignored operator state reached the candidate capsule"
  [[ ! -e "$VERIFY_SOURCE_INVENTORY" ]] \
    || test_fail "candidate tree inventory remained after materialization"
  declare -F verify_materialized_candidate_tree >/dev/null \
    || test_fail "candidate capsule has no complete inventory verifier"
  verify_materialized_candidate_tree "$repository"

  chmod 644 "$VERIFY_SOURCE_CAPSULE/executable.sh"
  expect_failure_diagnostic \
    'candidate capsule inventory does not match captured tree' "$diagnostic_file" \
    verify_materialized_candidate_tree "$repository"
  chmod 755 "$VERIFY_SOURCE_CAPSULE/executable.sh"

  printf 'changed\n' >"$VERIFY_SOURCE_CAPSULE/tracked.txt"
  : >"$diagnostic_file"
  expect_failure_diagnostic \
    'candidate capsule inventory does not match captured tree' "$diagnostic_file" \
    verify_materialized_candidate_tree "$repository"
  cp "$repository/tracked.txt" "$VERIFY_SOURCE_CAPSULE/tracked.txt"

  rm -f -- "$VERIFY_SOURCE_CAPSULE/tracked-link"
  printf 'wrong type\n' >"$VERIFY_SOURCE_CAPSULE/tracked-link"
  : >"$diagnostic_file"
  expect_failure_diagnostic \
    'candidate capsule inventory does not match captured tree' "$diagnostic_file" \
    verify_materialized_candidate_tree "$repository"
  rm -f -- "$VERIFY_SOURCE_CAPSULE/tracked-link"
  ln -s tracked.txt "$VERIFY_SOURCE_CAPSULE/tracked-link"

  printf 'unexpected\n' >"$VERIFY_SOURCE_CAPSULE/untracked.txt"
  : >"$diagnostic_file"
  expect_failure_diagnostic \
    'candidate capsule inventory does not match captured tree' "$diagnostic_file" \
    verify_materialized_candidate_tree "$repository"
  cleanup_registered_private_paths
)

test_private_cleanup_failure_is_propagated() (
  local private_path
  initialize_invocation_identity cleanup-failure
  create_registered_private_directory raw-scan
  private_path="$VERIFY_PRIVATE_DIRECTORY"
  rm() { return 29; }
  expect_failure remove_registered_private_path "$private_path"
  [[ -d "$private_path" ]] || test_fail "cleanup fixture did not retain its failed target"
  unset -f rm
  command rm -rf -- "$private_path"
)

test_raw_report_cleanup_failure_is_propagated() (
  local private_path raw_report
  initialize_invocation_identity raw-cleanup-failure
  create_registered_private_directory raw-scan
  private_path="$VERIFY_PRIVATE_DIRECTORY"
  raw_report="$private_path/report.json"
  printf '{}\n' >"$raw_report"
  declare -F remove_registered_private_file >/dev/null \
    || test_fail "raw report cleanup helper is missing"
  rm() { return 31; }
  expect_failure remove_registered_private_file "$private_path" "$raw_report"
  [[ -f "$raw_report" ]] || test_fail "raw cleanup fixture did not retain its failed target"
  unset -f rm
  command rm -rf -- "$private_path"
)

test_epoch3_policy_anchor_uses_epoch2_only_for_the_exact_first_add() (
  local repository epoch2_anchor transition_candidate subsequent_candidate
  repository="$(mktemp -d /tmp/valtally-epoch3-anchor.XXXXXX)"
  trap 'rm -rf -- "$repository"' EXIT
  git -C "$repository" init --quiet
  git -C "$repository" config user.name 'Valtally verifier'
  git -C "$repository" config user.email 'verifier.invalid@example.invalid'
  mkdir -p "$repository/evals/agent"
  printf '{"policy_epoch":2}\n' >"$repository/evals/agent/policy-anchor.json"
  git -C "$repository" add evals/agent/policy-anchor.json
  git -C "$repository" commit --quiet -m epoch-2
  epoch2_anchor="$(git -C "$repository" rev-parse HEAD)"
  printf 'services: {}\n' >"$repository/compose.yaml"
  git -C "$repository" add compose.yaml
  git -C "$repository" commit --quiet -m compose-feature
  printf '{"policy_epoch":3}\n' >"$repository/evals/agent/policy-epoch-3.json"
  git -C "$repository" add evals/agent/policy-epoch-3.json
  git -C "$repository" commit --quiet -m epoch-3
  transition_candidate="$(git -C "$repository" rev-parse HEAD)"

  resolve_trusted_file_anchor "$repository" evals/agent/policy-epoch-3.json
  [[ "$VERIFY_TRUSTED_FILE_ANCHOR" == "$transition_candidate" ]] \
    || test_fail "epoch-3 first-add did not identify the exact transition candidate"
  resolve_trusted_file_anchor "$repository" evals/agent/policy-anchor.json
  [[ "$VERIFY_TRUSTED_FILE_ANCHOR" == "$epoch2_anchor" ]] \
    || test_fail "epoch-3 transition did not fall back to the immutable epoch-2 anchor"

  printf 'subsequent\n' >"$repository/subsequent.txt"
  git -C "$repository" add subsequent.txt
  git -C "$repository" commit --quiet -m subsequent
  subsequent_candidate="$(git -C "$repository" rev-parse HEAD)"
  resolve_trusted_file_anchor "$repository" evals/agent/policy-epoch-3.json
  [[ "$VERIFY_TRUSTED_FILE_ANCHOR" == "$transition_candidate" \
    && "$VERIFY_TRUSTED_FILE_ANCHOR" != "$subsequent_candidate" ]] \
    || test_fail "a later candidate re-entered the epoch-3 transition"
)

test_agent_eval_host_selects_the_explicit_epoch3_anchor() (
  local verifier
  verifier="$(<"$SCRIPT_DIR/verify.sh")"
  grep -Fq \
    'resolve_trusted_file_anchor "$REPO_ROOT" evals/agent/policy-epoch-3.json' \
    <<<"$verifier" \
    || test_fail "agent-eval host does not resolve the explicit epoch-3 artifact"
  grep -Fq 'VALTALLY_EVAL_POLICY_TRANSITION=0' <<<"$verifier" \
    || test_fail "agent-eval host lacks a closed transition default"
  grep -Fq 'VALTALLY_EVAL_POLICY_TRANSITION=1' <<<"$verifier" \
    || test_fail "agent-eval host lacks exact first-add transition mode"
  grep -Fq -- '--env VALTALLY_EVAL_POLICY_TRANSITION' <<<"$verifier" \
    || test_fail "agent-eval host does not pass its transition disposition"
  ! grep -Eq 'policy-(epoch-)?\*|policy-epoch-\$' <<<"$verifier" \
    || test_fail "agent-eval host scans a candidate-selectable epoch name"
)

test_epoch3_policy_cli_accepts_only_the_closed_transition() (
  local git_evidence
  local -a transition_paths=(
    compose.yaml
    docs/engineering/delivery-quality.md
    evals/agent/harness-paths.json
    evals/agent/policy-epoch-3-trials.json
    evals/agent/policy-epoch-3.json
    scripts/verify-delivery-quality.js
    scripts/verify.sh
  )
  git_evidence="$(
    node --input-type=module <<'JS'
import { readFileSync } from 'node:fs';
const report = JSON.parse(readFileSync('evals/agent/baseline-report.json', 'utf8'));
for (const testCase of report.cases) {
  process.stdout.write([
    testCase.id,
    '1',
    '1',
    testCase.changed_files,
    testCase.inserted_lines,
    testCase.deleted_lines,
    testCase.production_lines_added,
  ].join('\t') + '\n');
}
JS
  )" || test_fail "agent-eval fixture evidence could not be created"

  encode_changed_paths() {
    local encoded
    encoded="$(printf '%s\0' "$@" | od -An -v -tx1 | tr -d ' \n')" \
      || return $?
    printf 'hex-v1:%s' "$encoded"
  }
  run_epoch3_policy_check() {
    local transition="$1"
    shift
    local changed_paths
    changed_paths="$(encode_changed_paths "$@")" || return $?
    VALTALLY_EVAL_CHANGED_PATHS_ENCODED="$changed_paths" \
    VALTALLY_EVAL_GIT_EVIDENCE="$git_evidence" \
    VALTALLY_EVAL_PARENT_BASELINE_PRESENT=1 \
    VALTALLY_EVAL_POLICY_BOOTSTRAP=0 \
    VALTALLY_EVAL_POLICY_TRANSITION="$transition" \
      node scripts/verify-delivery-quality.js agent-eval check >/dev/null 2>&1
  }

  run_epoch3_policy_check 1 "${transition_paths[@]}" \
    || test_fail "the exact epoch-3 transition was refused"
  expect_failure run_epoch3_policy_check 1 "${transition_paths[@]:1}"
  expect_failure run_epoch3_policy_check 1 "${transition_paths[@]:0:6}"
  expect_failure run_epoch3_policy_check 1 "${transition_paths[@]}" AGENTS.md
  expect_failure run_epoch3_policy_check 1 \
    "${transition_paths[@]}" compose.override.yaml
  expect_failure run_epoch3_policy_check 0 "${transition_paths[@]}"
  run_epoch3_policy_check 0 compose.yaml \
    || test_fail "a subsequent feature-maintained Compose change was refused"
)

test_trusted_file_anchor_survives_stacked_rebaseline_and_rejects_readd() (
  local repository baseline_path initial_anchor
  repository="$(mktemp -d /tmp/valtally-trusted-history.XXXXXX)"
  baseline_path='docs/engineering/delivery-baseline.json'
  trap 'rm -rf -- "$repository"' EXIT
  git -C "$repository" init --quiet
  git -C "$repository" config user.name 'Valtally verifier'
  git -C "$repository" config user.email 'verifier.invalid@example.invalid'
  mkdir -p "$repository/docs/engineering"
  printf '{"value":100}\n' >"$repository/$baseline_path"
  git -C "$repository" add "$baseline_path"
  git -C "$repository" commit --quiet -m baseline
  initial_anchor="$(git -C "$repository" rev-parse HEAD)"
  printf '{"value":150}\n' >"$repository/$baseline_path"
  git -C "$repository" commit --quiet -am rebaseline
  printf 'unrelated\n' >"$repository/unrelated.txt"
  git -C "$repository" add unrelated.txt
  git -C "$repository" commit --quiet -m unrelated

  resolve_trusted_file_anchor "$repository" "$baseline_path"
  [[ "$VERIFY_TRUSTED_FILE_ANCHOR" == "$initial_anchor" ]] \
    || test_fail "stacked commits changed the trusted baseline anchor"
  read_trusted_file_at_anchor "$repository" "$baseline_path"
  [[ "$VERIFY_TRUSTED_FILE_CONTENT" == '{"value":100}' ]] \
    || test_fail "trusted baseline content came from a candidate rebaseline"

  git -C "$repository" rm --quiet "$baseline_path"
  git -C "$repository" commit --quiet -m delete-baseline
  mkdir -p "$repository/docs/engineering"
  printf '{"value":150}\n' >"$repository/$baseline_path"
  git -C "$repository" add "$baseline_path"
  git -C "$repository" commit --quiet -m readd-baseline
  expect_failure resolve_trusted_file_anchor "$repository" "$baseline_path"
)

test_trusted_file_anchor_rejects_rename_away_and_back_with_ambient_detection() (
  local repository baseline_path diagnostic_file
  repository="$(mktemp -d /tmp/valtally-trusted-rename-history.XXXXXX)"
  diagnostic_file="$(mktemp /tmp/valtally-trusted-rename-diagnostic.XXXXXX)"
  baseline_path='evals/agent/baseline-report.json'
  trap 'rm -rf -- "$repository"; rm -f -- "$diagnostic_file"' EXIT
  git -C "$repository" init --quiet
  git -C "$repository" config user.name 'Valtally verifier'
  git -C "$repository" config user.email 'verifier.invalid@example.invalid'
  git -C "$repository" config diff.renames true
  mkdir -p "$repository/evals/agent"
  printf '{}\n' >"$repository/$baseline_path"
  git -C "$repository" add "$baseline_path"
  git -C "$repository" commit --quiet -m baseline
  git -C "$repository" mv "$baseline_path" "$repository/evals/agent/moved-report.json"
  git -C "$repository" commit --quiet -m rename-away
  git -C "$repository" mv "$repository/evals/agent/moved-report.json" "$baseline_path"
  git -C "$repository" commit --quiet -m rename-back

  expect_failure_diagnostic \
    'trusted file was deleted, re-added, or added ambiguously' "$diagnostic_file" \
    resolve_trusted_file_anchor "$repository" "$baseline_path"
)

test_trusted_anchor_add_delete_queries_disable_ambient_renames() (
  local definition
  definition="$(declare -f resolve_trusted_file_anchor)"
  [[ "$(grep -o -- '--no-renames' <<<"$definition" | wc -l | tr -d ' ')" == 2 ]] \
    || test_fail "trusted add/delete history queries do not both disable ambient renames"
)

test_trusted_change_range_is_lossless_and_nul_safe() (
  local repository report_path candidate protected_path unrelated_path expected_hex
  repository="$(mktemp -d /tmp/valtally-trusted-eval-range.XXXXXX)"
  report_path='evals/agent/baseline-report.json'
  trap 'rm -rf -- "$repository"' EXIT
  git -C "$repository" init --quiet
  git -C "$repository" config user.name 'Valtally verifier'
  git -C "$repository" config user.email 'verifier.invalid@example.invalid'
  mkdir -p "$repository/evals/agent"
  printf '{}\n' >"$repository/$report_path"
  git -C "$repository" add "$report_path"
  git -C "$repository" commit --quiet -m baseline
  protected_path=$'scripts/verify-control-\n-\t-\x1f-\u00e9.sh'
  mkdir -p "$repository/scripts"
  printf '#!/bin/sh\nexit 0\n' >"$repository/$protected_path"
  git -C "$repository" add -- "$protected_path"
  git -C "$repository" commit --quiet -m protected-change
  unrelated_path='unrelated.txt'
  printf 'unrelated\n' >"$repository/$unrelated_path"
  git -C "$repository" add -- "$unrelated_path"
  git -C "$repository" commit --quiet -m unrelated
  candidate="$(git -C "$repository" rev-parse HEAD)"

  resolve_trusted_file_anchor "$repository" "$report_path"
  read_changed_paths_since_trusted_anchor "$repository" "$candidate"
  expected_hex="$(
    printf '%s\0%s\0' "$protected_path" "$unrelated_path" \
      | od -An -v -tx1 \
      | tr -d ' \n'
  )"
  [[ "${VERIFY_TRUSTED_CHANGED_PATHS_ENCODED-}" == "hex-v1:$expected_hex" ]] \
    || test_fail "trusted range changed paths were not encoded losslessly"
  [[ -z "${VERIFY_TRUSTED_CHANGED_PATHS+x}" ]] \
    || test_fail "trusted range retained an ambiguous text path channel"
)

test_unsafe_eval_manifest_fails_before_git_output_or_file_mutation() (
  local calls_file protected_file protected_copy output status=0
  local oid='0000000000000000000000000000000000000000'
  calls_file="$(mktemp /tmp/valtally-eval-git-calls.XXXXXX)"
  protected_file="$(mktemp /tmp/valtally-eval-protected.XXXXXX)"
  protected_copy="$(mktemp /tmp/valtally-eval-protected-copy.XXXXXX)"
  trap 'rm -f -- "$calls_file" "$protected_file" "$protected_copy"' EXIT
  printf '%s\n' "$(new_invocation_nonce)" >"$protected_file"
  cp "$protected_file" "$protected_copy"
  declare -F collect_agent_eval_git_evidence_from_manifest >/dev/null \
    || test_fail "safe agent-eval manifest collector is missing"
  git() {
    printf '%s\n' "$*" >>"$calls_file"
    return 97
  }

  output="$(
    collect_agent_eval_git_evidence_from_manifest \
      /synthetic/repository "$oid" \
      "safe-id"$'\t'"--output=$protected_file"$'\t'"$oid" 2>/dev/null
  )" || status=$?
  (( status != 0 )) || test_fail "option-shaped eval revision was accepted"
  [[ -z "$output" ]] || test_fail "invalid eval manifest reached stdout"
  [[ ! -s "$calls_file" ]] || test_fail "invalid eval manifest reached Git"
  cmp -s "$protected_file" "$protected_copy" \
    || test_fail "invalid eval manifest modified a host file"

  expect_failure collect_agent_eval_git_evidence_from_manifest \
    /synthetic/repository "$oid" \
    "safe"$'\n'"injected"$'\t'"$oid"$'\t'"$oid"
  [[ ! -s "$calls_file" ]] || test_fail "newline-injected eval manifest reached Git"
)

test_eval_git_objects_parent_and_ancestry_are_canonical_before_diff() (
  local repository base candidate blob tree call_log merge first_parent status=0
  repository="$(mktemp -d /tmp/valtally-eval-git-repository.XXXXXX)"
  call_log="$(mktemp /tmp/valtally-eval-git-order.XXXXXX)"
  trap 'rm -rf -- "$repository"; rm -f -- "$call_log"' EXIT
  git -C "$repository" init --quiet --initial-branch=main
  git -C "$repository" config user.name 'Valtally verifier'
  git -C "$repository" config user.email 'verifier.invalid@example.invalid'
  printf 'base\n' >"$repository/base.txt"
  git -C "$repository" add base.txt
  git -C "$repository" commit --quiet -m base
  base="$(git -C "$repository" rev-parse HEAD)"
  printf 'candidate\n' >"$repository/candidate.txt"
  git -C "$repository" add candidate.txt
  git -C "$repository" commit --quiet -m candidate
  candidate="$(git -C "$repository" rev-parse HEAD)"
  blob="$(git -C "$repository" rev-parse "$candidate:candidate.txt")"
  tree="$(git -C "$repository" rev-parse "${candidate}^{tree}")"
  declare -F read_agent_eval_git_case_evidence >/dev/null \
    || test_fail "canonical agent-eval Git reader is missing"

  git() {
    printf '%s\n' "$*" >>"$call_log"
    command git "$@"
  }
  read_agent_eval_git_case_evidence "$repository" "$candidate" "$base" "$candidate"
  [[ "$VERIFY_EVAL_FOCUSED_COMMIT" == 1 && "$VERIFY_EVAL_CANDIDATE_PRESENT" == 1 ]] \
    || test_fail "valid focused eval commit was not proven"
  [[ "$VERIFY_EVAL_GIT_STATS" =~ ^[0-9]+$'\t'[0-9]+$'\t'[0-9]+$'\t'[0-9]+$ ]] \
    || test_fail "valid eval Git statistics are malformed"

  for invalid_parent in "$blob" "$tree" "$candidate"; do
    : >"$call_log"
    expect_failure read_agent_eval_git_case_evidence \
      "$repository" "$candidate" "$invalid_parent" "$candidate"
    ! grep -Fq ' diff ' "$call_log" \
      || test_fail "invalid eval parent reached Git diff"
  done

  : >"$call_log"
  expect_failure collect_agent_eval_git_evidence_from_manifest \
    "$repository" "$candidate" \
    "first-id"$'\t'"$base"$'\t'"$candidate"$'\n'\
"second-id"$'\t'"$blob"$'\t'"$candidate"
  ! grep -Fq ' diff ' "$call_log" \
    || test_fail "a later invalid eval row allowed an earlier Git diff"

  command git -C "$repository" checkout --quiet -b side "$base"
  printf 'side\n' >"$repository/side.txt"
  command git -C "$repository" add side.txt
  command git -C "$repository" commit --quiet -m side
  command git -C "$repository" checkout --quiet main
  printf 'main\n' >"$repository/main.txt"
  command git -C "$repository" add main.txt
  command git -C "$repository" commit --quiet -m main
  command git -C "$repository" merge --quiet --no-ff -m merge side
  merge="$(command git -C "$repository" rev-parse HEAD)"
  first_parent="$(command git -C "$repository" rev-parse HEAD^1)"
  : >"$call_log"
  expect_failure read_agent_eval_git_case_evidence \
    "$repository" "$merge" "$first_parent" "$merge"
  ! grep -Fq ' diff ' "$call_log" \
    || test_fail "non-sole eval parent reached Git diff"

  git() {
    printf '%s\n' "$*" >>"$call_log"
    if [[ " $* " == *' merge-base '* ]]; then
      return 71
    fi
    command git "$@"
  }
  : >"$call_log"
  read_agent_eval_git_case_evidence \
    "$repository" "$candidate" "$base" "$candidate" >/dev/null 2>&1 \
    || status=$?
  (( status != 0 )) || test_fail "merge-base execution error was accepted"
  ! grep -Fq ' diff ' "$call_log" \
    || test_fail "merge-base execution error reached Git diff"
)

test_invocations_with_one_attribution_are_unique
test_invalid_attribution_fails_before_identity_creation
test_foreign_project_collision_never_runs_compose_down
test_reused_project_claim_rechecks_absence_before_mutation
test_foreign_image_collision_never_builds_tags_or_removes
test_image_and_container_inventory_errors_never_establish_claims
test_owned_image_identity_does_not_depend_on_a_caller_tag_variable
test_direct_image_cleanup_recovers_after_post_build_inventory_failure
test_compose_image_cleanup_recovers_after_post_build_inventory_failure
test_post_build_recovery_retains_a_foreign_image
test_standalone_container_is_named_labeled_and_tracked
test_foreign_standalone_container_is_not_removed
test_cleanup_query_errors_retain_image_and_container_claims
test_cleanup_proves_removed_images_and_containers_are_absent
test_candidate_capsule_contains_only_the_exact_tracked_tree
test_private_cleanup_failure_is_propagated
test_raw_report_cleanup_failure_is_propagated
test_epoch3_policy_anchor_uses_epoch2_only_for_the_exact_first_add
test_agent_eval_host_selects_the_explicit_epoch3_anchor
test_epoch3_policy_cli_accepts_only_the_closed_transition
test_trusted_file_anchor_survives_stacked_rebaseline_and_rejects_readd
test_trusted_file_anchor_rejects_rename_away_and_back_with_ambient_detection
test_trusted_anchor_add_delete_queries_disable_ambient_renames
test_trusted_change_range_is_lossless_and_nul_safe
test_unsafe_eval_manifest_fails_before_git_output_or_file_mutation
test_eval_git_objects_parent_and_ancestry_are_canonical_before_diff
