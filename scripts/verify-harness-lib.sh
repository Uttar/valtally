# Shared host-side primitives for scripts/verify.sh. This file is sourced; it is not a
# second verification entry point.

verify_harness_diagnostic() {
  printf 'verify: %s\n' "$1" >&2
  return 1
}

# Task verification never escalates to the full suite based on paths or Git state.
# --since remains accepted for existing callers, but now selects smoke as well.
select_verification_checks() {
  local repository="$1" name
  shift
  VERIFY_SELECTED_CHECKS=()
  if [[ $# -eq 0 ]]; then
    VERIFY_SELECTED_CHECKS=(smoke)
    return 0
  fi
  if [[ "$1" == --since ]]; then
    [[ $# -eq 2 ]] || { verify_harness_diagnostic 'use --since with exactly one base revision'; return 1; }
    VERIFY_SELECTED_CHECKS=(smoke)
    return 0
  fi
  if [[ "$1" == --full ]]; then
    [[ $# -eq 1 ]] || { verify_harness_diagnostic 'use --full alone'; return 1; }
    for name in "${CHECKS[@]}"; do
      [[ "$name" == smoke || "$name" == github-ci || "$name" == metrics || "$name" == agent-eval ]] && continue
      VERIFY_SELECTED_CHECKS+=("$name")
    done
    return 0
  fi
  for name in "$@"; do
    [[ " ${CHECKS[*]} " == *" $name "* ]] || {
      verify_harness_diagnostic 'unknown verification check'
      return 1
    }
    if [[ ( "$name" == smoke || "$name" == github-ci ) && $# -ne 1 ]]; then
      verify_harness_diagnostic 'run each bounded profile separately from other checks'
      return 1
    fi
    VERIFY_SELECTED_CHECKS+=("$name")
  done
}

new_invocation_nonce() {
  od -An -N12 -tx1 /dev/urandom | tr -d ' \n'
}

initialize_invocation_identity() {
  local attribution="${1-}" nonce resource_slug
  VERIFY_INVOCATION_ID=''
  [[ "$attribution" =~ ^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$ ]] \
    || verify_harness_diagnostic 'verification run attribution is invalid' \
    || return $?
  nonce="$(new_invocation_nonce)"
  [[ "$nonce" =~ ^[0-9a-f]{24}$ ]] \
    || verify_harness_diagnostic 'verification invocation nonce could not be generated' \
    || return $?
  resource_slug="$(printf '%s' "$attribution" | tr '[:upper:].' '[:lower:]-')"

  VERIFY_RUN_ATTRIBUTION="$attribution"
  VERIFY_INVOCATION_ID="${resource_slug}-${nonce}"
  VERIFY_OWNERSHIP_TOKEN="$VERIFY_INVOCATION_ID"
  VERIFY_OWNERSHIP_LABEL='com.valtally.verify.owner'
  VERIFY_ATTRIBUTION_LABEL='com.valtally.verify.attribution'
  VERIFY_TOOLCHAIN_IMAGE="valtally-verify-toolchain:${VERIFY_INVOCATION_ID}"
  VERIFY_BROWSER_IMAGE="valtally-verify-browser:${VERIFY_INVOCATION_ID}"
  VERIFY_SCANNER_IMAGE="valtally-verify-scanner:${VERIFY_INVOCATION_ID}"
  VERIFY_APP_IMAGE="valtally-verify-${VERIFY_INVOCATION_ID}:app"
  VERIFY_SCAN_IMAGE="valtally-verify-${VERIFY_INVOCATION_ID}:release-scan"
  VERIFY_APP_HOLD_IMAGE="valtally-verify-${VERIFY_INVOCATION_ID}:app-hold"
  VERIFY_INTEGRATION_PROJECT="valtally-verify-${VERIFY_INVOCATION_ID}-integration"
  VERIFY_E2E_PROJECT="valtally-verify-${VERIFY_INVOCATION_ID}-e2e"
  VERIFY_STANDALONE_SEQUENCE=0

  unset VERIFY_CLAIMED_PROJECTS VERIFY_CLAIMED_IMAGE_TAGS VERIFY_CLAIMED_IMAGE_IDS
  unset VERIFY_CLAIMED_STANDALONE_CONTAINERS
  unset VERIFY_REGISTERED_PRIVATE_PATHS
  declare -gA VERIFY_CLAIMED_PROJECTS=()
  declare -gA VERIFY_CLAIMED_IMAGE_TAGS=()
  declare -gA VERIFY_CLAIMED_IMAGE_IDS=()
  declare -gA VERIFY_CLAIMED_STANDALONE_CONTAINERS=()
  declare -gA VERIFY_REGISTERED_PRIVATE_PATHS=()
  declare -ga VERIFY_STANDALONE_CONTAINERS=()
  declare -ga VERIFY_PRIVATE_PATH_ORDER=()
  VERIFY_PRIVATE_DIRECTORY=''
  VERIFY_CANDIDATE_COMMIT=''
  VERIFY_CANDIDATE_TREE=''
  VERIFY_SOURCE_CAPSULE=''
  VERIFY_SOURCE_CAPSULE_ROOT=''
  VERIFY_SOURCE_INVENTORY=''
}

project_has_resources() {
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
  [[ -n "$containers$volumes$networks" ]]
}

claim_compose_project() {
  local project="$1" status=0
  [[ "$project" == *"$VERIFY_INVOCATION_ID"* ]] \
    || verify_harness_diagnostic 'Compose project is outside this invocation' \
    || return $?
  if [[ -n "${VERIFY_CLAIMED_PROJECTS[$project]+present}" ]]; then
    [[ "${VERIFY_CLAIMED_PROJECTS[$project]}" == "$VERIFY_OWNERSHIP_TOKEN" ]] \
      || verify_harness_diagnostic 'Compose project has foreign ownership' \
      || return $?
    project_has_resources "$project" || status=$?
    case "$status" in
      0) verify_harness_diagnostic 'resources appeared before a claimed project was reused'; return $? ;;
      1) return 0 ;;
      *) verify_harness_diagnostic 'Compose project reuse check failed'; return $? ;;
    esac
  fi
  project_has_resources "$project" || status=$?
  case "$status" in
    0) verify_harness_diagnostic 'Compose project identity already exists'; return $? ;;
    1) ;;
    *) verify_harness_diagnostic 'Compose project collision check failed'; return $? ;;
  esac
  VERIFY_CLAIMED_PROJECTS["$project"]="$VERIFY_OWNERSHIP_TOKEN"
}

compose_project_is_claimed() {
  local project="$1"
  [[ "${VERIFY_CLAIMED_PROJECTS[$project]-}" == "$VERIFY_OWNERSHIP_TOKEN" ]]
}

query_image_tag_identity() {
  local tag="$1" output='' status=0 reference identity extra matches=0
  VERIFY_QUERIED_IMAGE_ID=''
  output="$(
    docker image ls --all --no-trunc \
      --filter "reference=$tag" --format '{{.Repository}}:{{.Tag}}\t{{.ID}}' 2>/dev/null
  )" || status=$?
  if (( status != 0 )); then
    verify_harness_diagnostic 'verification image inventory query failed' >/dev/null
    return 2
  fi
  while IFS=$'\t' read -r reference identity extra; do
    [[ -n "$reference$identity$extra" ]] || continue
    [[ -z "$extra" && -n "$reference" && "$identity" =~ ^sha256:[0-9a-f]{64}$ ]] \
      || {
        verify_harness_diagnostic 'verification image inventory response is invalid' >/dev/null
        return 2
      }
    [[ "$reference" == "$tag" ]] || continue
    matches=$((matches + 1))
    VERIFY_QUERIED_IMAGE_ID="$identity"
  done <<<"$output"
  (( matches <= 1 )) \
    || {
      verify_harness_diagnostic 'verification image inventory response is invalid' >/dev/null
      return 2
    }
  (( matches == 1 ))
}

query_image_ownership_proof() {
  local tag="$1" output='' status=0 identity owner compose_project extra
  VERIFY_INSPECTED_IMAGE_ID=''
  VERIFY_INSPECTED_IMAGE_OWNER=''
  VERIFY_INSPECTED_IMAGE_COMPOSE_PROJECT=''
  output="$(
    docker image inspect \
      --format "{{.Id}}|{{ index .Config.Labels \"$VERIFY_OWNERSHIP_LABEL\" }}|{{ index .Config.Labels \"com.docker.compose.project\" }}" \
      "$tag" 2>/dev/null
  )" || status=$?
  if (( status != 0 )); then
    verify_harness_diagnostic 'verification image ownership query failed' >/dev/null
    return 2
  fi
  IFS='|' read -r identity owner compose_project extra <<<"$output"
  [[ "$output" != *$'\n'* \
    && -z "$extra" \
    && "$identity" =~ ^sha256:[0-9a-f]{64}$ ]] \
    || {
      verify_harness_diagnostic 'verification image ownership response is invalid' >/dev/null
      return 2
    }
  VERIFY_INSPECTED_IMAGE_ID="$identity"
  VERIFY_INSPECTED_IMAGE_OWNER="$owner"
  VERIFY_INSPECTED_IMAGE_COMPOSE_PROJECT="$compose_project"
}

recover_owned_image_identity() {
  local tag="$1" inventory_id="$2" query_status=0
  [[ "${VERIFY_CLAIMED_IMAGE_TAGS[$tag]-}" == "$VERIFY_OWNERSHIP_TOKEN" \
    && -z "${VERIFY_CLAIMED_IMAGE_IDS[$tag]-}" ]] \
    || verify_harness_diagnostic 'verification image recovery has no unresolved claim' \
    || return $?
  query_image_ownership_proof "$tag" || return $?
  [[ "$VERIFY_INSPECTED_IMAGE_ID" == "$inventory_id" ]] \
    || verify_harness_diagnostic 'verification image ownership proof disagrees with inventory' \
    || return $?
  if [[ "$VERIFY_INSPECTED_IMAGE_OWNER" != "$VERIFY_OWNERSHIP_TOKEN" ]]; then
    [[ -n "$VERIFY_INSPECTED_IMAGE_COMPOSE_PROJECT" ]] \
      && compose_project_is_claimed "$VERIFY_INSPECTED_IMAGE_COMPOSE_PROJECT" \
      || verify_harness_diagnostic \
        'refusing to recover image ownership without exact invocation proof' \
      || return $?
  fi

  query_image_tag_identity "$tag" || query_status=$?
  (( query_status < 2 )) || return "$query_status"
  (( query_status == 0 )) \
    && [[ "$VERIFY_QUERIED_IMAGE_ID" == "$inventory_id" ]] \
    || verify_harness_diagnostic 'verification image changed during ownership recovery' \
    || return $?
  VERIFY_CLAIMED_IMAGE_IDS["$tag"]="$inventory_id"
}

query_standalone_container_identity() {
  local name="$1" output='' status=0 found_name identity extra matches=0
  output="$(
    docker container ls --all --no-trunc \
      --filter "name=^/${name}$" --format '{{.Names}}\t{{.ID}}' 2>/dev/null
  )" || status=$?
  if (( status != 0 )); then
    verify_harness_diagnostic 'standalone container inventory query failed' >/dev/null
    return 2
  fi
  while IFS=$'\t' read -r found_name identity extra; do
    [[ -n "$found_name$identity$extra" ]] || continue
    [[ -z "$extra" && -n "$found_name" && "$identity" =~ ^[0-9a-f]{64}$ ]] \
      || {
        verify_harness_diagnostic 'standalone container inventory response is invalid' >/dev/null
        return 2
      }
    [[ "$found_name" == "$name" ]] || continue
    matches=$((matches + 1))
  done <<<"$output"
  (( matches <= 1 )) \
    || {
      verify_harness_diagnostic 'standalone container inventory response is invalid' >/dev/null
      return 2
    }
  (( matches == 1 ))
}

prepare_owned_image_build() {
  local tag="$1" actual expected query_status=0
  if [[ -z "${VERIFY_CLAIMED_IMAGE_TAGS[$tag]+present}" ]]; then
    query_image_tag_identity "$tag" || query_status=$?
    case "$query_status" in
      0) verify_harness_diagnostic 'verification image tag already exists'; return $? ;;
      1) ;;
      *) return "$query_status" ;;
    esac
    VERIFY_CLAIMED_IMAGE_TAGS["$tag"]="$VERIFY_OWNERSHIP_TOKEN"
    VERIFY_CLAIMED_IMAGE_IDS["$tag"]=''
    return 0
  fi
  [[ "${VERIFY_CLAIMED_IMAGE_TAGS[$tag]}" == "$VERIFY_OWNERSHIP_TOKEN" ]] \
    || verify_harness_diagnostic 'verification image tag has foreign ownership' \
    || return $?
  expected="${VERIFY_CLAIMED_IMAGE_IDS[$tag]}"
  query_status=0
  query_image_tag_identity "$tag" || query_status=$?
  (( query_status < 2 )) || return "$query_status"
  if [[ -z "$expected" ]]; then
    (( query_status == 1 )) \
      || verify_harness_diagnostic 'unbuilt verification image tag appeared unexpectedly'
    return $?
  fi
  (( query_status == 0 )) \
    || verify_harness_diagnostic 'owned verification image tag disappeared' \
    || return $?
  actual="$VERIFY_QUERIED_IMAGE_ID"
  [[ "$actual" == "$expected" ]] \
    || verify_harness_diagnostic 'owned verification image tag changed unexpectedly'
}

record_owned_image() {
  local tag="$1" actual query_status=0
  [[ "${VERIFY_CLAIMED_IMAGE_TAGS[$tag]-}" == "$VERIFY_OWNERSHIP_TOKEN" ]] \
    || verify_harness_diagnostic 'verification image tag was not claimed before mutation' \
    || return $?
  query_image_tag_identity "$tag" || query_status=$?
  (( query_status < 2 )) || return "$query_status"
  (( query_status == 0 )) \
    || verify_harness_diagnostic 'verification image build produced no tagged image' \
    || return $?
  actual="$VERIFY_QUERIED_IMAGE_ID"
  [[ "$actual" =~ ^sha256:[0-9a-f]{64}$ ]] \
    || verify_harness_diagnostic 'verification image identity is invalid' \
    || return $?
  VERIFY_CLAIMED_IMAGE_IDS["$tag"]="$actual"
}

assert_owned_image() {
  local tag="$1" actual expected query_status=0
  expected="${VERIFY_CLAIMED_IMAGE_IDS[$tag]-}"
  [[ "${VERIFY_CLAIMED_IMAGE_TAGS[$tag]-}" == "$VERIFY_OWNERSHIP_TOKEN" && -n "$expected" ]] \
    || verify_harness_diagnostic 'verification image has no ownership record' \
    || return $?
  query_image_tag_identity "$tag" || query_status=$?
  (( query_status < 2 )) || return "$query_status"
  (( query_status == 0 )) \
    || verify_harness_diagnostic 'owned verification image is unavailable' \
    || return $?
  actual="$VERIFY_QUERIED_IMAGE_ID"
  [[ "$actual" == "$expected" ]] \
    || verify_harness_diagnostic 'owned verification image identity changed'
}

remove_owned_image() {
  local tag="$1" actual expected query_status=0
  expected="${VERIFY_CLAIMED_IMAGE_IDS[$tag]-}"
  [[ "${VERIFY_CLAIMED_IMAGE_TAGS[$tag]-}" == "$VERIFY_OWNERSHIP_TOKEN" ]] \
    || verify_harness_diagnostic 'refusing to remove an unowned image tag' \
    || return $?
  query_image_tag_identity "$tag" || query_status=$?
  (( query_status < 2 )) || return "$query_status"
  if (( query_status == 1 )); then
    unset 'VERIFY_CLAIMED_IMAGE_TAGS[$tag]' 'VERIFY_CLAIMED_IMAGE_IDS[$tag]'
    return 0
  fi
  actual="$VERIFY_QUERIED_IMAGE_ID"
  if [[ -z "$expected" ]]; then
    recover_owned_image_identity "$tag" "$actual" || return $?
    expected="${VERIFY_CLAIMED_IMAGE_IDS[$tag]}"
  fi
  [[ -n "$expected" && "$actual" == "$expected" ]] \
    || verify_harness_diagnostic 'refusing to remove a changed image tag' \
    || return $?
  docker image rm "$tag" >/dev/null || return $?
  query_status=0
  query_image_tag_identity "$tag" || query_status=$?
  (( query_status < 2 )) || return "$query_status"
  (( query_status == 1 )) \
    || verify_harness_diagnostic 'owned verification image tag remains after cleanup' \
    || return $?
  unset 'VERIFY_CLAIMED_IMAGE_TAGS[$tag]' 'VERIFY_CLAIMED_IMAGE_IDS[$tag]'
}

cleanup_owned_images() {
  local tag step_status status=0
  for tag in "${!VERIFY_CLAIMED_IMAGE_TAGS[@]}"; do
    remove_owned_image "$tag" || step_status=$?
    step_status="${step_status:-0}"
    (( step_status == 0 || status != 0 )) || status=$step_status
    step_status=0
  done
  return "$status"
}

run_owned_container() {
  local kind="$1" name status=0 query_status=0
  shift
  [[ "$kind" =~ ^[a-z0-9-]+$ ]] \
    || verify_harness_diagnostic 'standalone container kind is invalid' \
    || return $?
  VERIFY_STANDALONE_SEQUENCE=$((VERIFY_STANDALONE_SEQUENCE + 1))
  name="valtally-verify-${VERIFY_INVOCATION_ID}-${kind}-${VERIFY_STANDALONE_SEQUENCE}"
  query_standalone_container_identity "$name" || query_status=$?
  case "$query_status" in
    0) verify_harness_diagnostic 'standalone container identity already exists'; return $? ;;
    1) ;;
    *) return "$query_status" ;;
  esac
  VERIFY_STANDALONE_CONTAINERS+=("$name")
  VERIFY_CLAIMED_STANDALONE_CONTAINERS["$name"]="$VERIFY_OWNERSHIP_TOKEN"
  docker run \
    --name "$name" \
    --label "$VERIFY_OWNERSHIP_LABEL=$VERIFY_OWNERSHIP_TOKEN" \
    --label "$VERIFY_ATTRIBUTION_LABEL=$VERIFY_RUN_ATTRIBUTION" \
    "$@" || status=$?
  return "$status"
}

cleanup_owned_standalone_containers() {
  local name owner step_status query_status status=0
  local -a retained=()
  for name in "${VERIFY_STANDALONE_CONTAINERS[@]}"; do
    [[ "${VERIFY_CLAIMED_STANDALONE_CONTAINERS[$name]-}" == "$VERIFY_OWNERSHIP_TOKEN" ]] \
      || {
        verify_harness_diagnostic 'standalone container has no ownership claim' || step_status=$?
        retained+=("$name")
        (( step_status == 0 || status != 0 )) || status=$step_status
        step_status=0
        continue
      }
    query_status=0
    query_standalone_container_identity "$name" || query_status=$?
    if (( query_status == 1 )); then
      unset 'VERIFY_CLAIMED_STANDALONE_CONTAINERS[$name]'
      continue
    fi
    if (( query_status >= 2 )); then
      retained+=("$name")
      (( status != 0 )) || status=$query_status
      continue
    fi
    owner="$(
      docker container inspect \
        --format '{{ index .Config.Labels "com.valtally.verify.owner" }}' "$name" 2>/dev/null
    )" || step_status=$?
    if (( ${step_status:-0} != 0 )); then
      verify_harness_diagnostic 'standalone container ownership query failed' || step_status=$?
    elif [[ "$owner" != "$VERIFY_OWNERSHIP_TOKEN" ]]; then
      verify_harness_diagnostic 'refusing to remove a foreign standalone container' || step_status=$?
    else
      docker rm -f "$name" >/dev/null || step_status=$?
      if (( ${step_status:-0} == 0 )); then
        query_status=0
        query_standalone_container_identity "$name" || query_status=$?
        if (( query_status == 0 )); then
          verify_harness_diagnostic 'owned standalone container remains after cleanup' \
            || step_status=$?
        elif (( query_status >= 2 )); then
          step_status=$query_status
        else
          unset 'VERIFY_CLAIMED_STANDALONE_CONTAINERS[$name]'
        fi
      fi
    fi
    step_status="${step_status:-0}"
    [[ -z "${VERIFY_CLAIMED_STANDALONE_CONTAINERS[$name]+present}" ]] \
      || retained+=("$name")
    (( step_status == 0 || status != 0 )) || status=$step_status
    step_status=0
  done
  VERIFY_STANDALONE_CONTAINERS=("${retained[@]}")
  return "$status"
}

create_registered_private_directory() {
  local kind="$1" directory
  [[ "$kind" =~ ^[a-z0-9-]+$ ]] \
    || verify_harness_diagnostic 'private directory kind is invalid' \
    || return $?
  directory="$(
    mktemp -d "${TMPDIR:-/tmp}/valtally-verify-${VERIFY_INVOCATION_ID}-${kind}.XXXXXX"
  )" || return $?
  VERIFY_REGISTERED_PRIVATE_PATHS["$directory"]="$VERIFY_OWNERSHIP_TOKEN"
  VERIFY_PRIVATE_PATH_ORDER+=("$directory")
  VERIFY_PRIVATE_DIRECTORY="$directory"
  chmod 700 "$directory" || return $?
}

remove_registered_private_path() {
  local target="$1"
  [[ "${VERIFY_REGISTERED_PRIVATE_PATHS[$target]-}" == "$VERIFY_OWNERSHIP_TOKEN" ]] \
    || verify_harness_diagnostic 'refusing to remove an unregistered private path' \
    || return $?
  [[ "$target" == "${TMPDIR:-/tmp}/valtally-verify-${VERIFY_INVOCATION_ID}-"* ]] \
    || verify_harness_diagnostic 'refusing to remove a private path outside this invocation' \
    || return $?
  rm -rf -- "$target" || return $?
  [[ ! -e "$target" ]] \
    || verify_harness_diagnostic 'private verification path remains after cleanup' \
    || return $?
  unset 'VERIFY_REGISTERED_PRIVATE_PATHS[$target]'
}

remove_registered_private_file() {
  local root="$1" target="$2"
  [[ "${VERIFY_REGISTERED_PRIVATE_PATHS[$root]-}" == "$VERIFY_OWNERSHIP_TOKEN" ]] \
    || verify_harness_diagnostic 'raw report root is not registered to this invocation' \
    || return $?
  [[ "$target" == "$root/"* && "$target" != "$root/" ]] \
    || verify_harness_diagnostic 'raw report path is outside its private root' \
    || return $?
  rm -f -- "$target" || return $?
  [[ ! -e "$target" ]] \
    || verify_harness_diagnostic 'raw scanner artifact remains after cleanup'
}

cleanup_registered_private_paths() {
  local target step_status=0 status=0
  for target in "${VERIFY_PRIVATE_PATH_ORDER[@]}"; do
    [[ -n "${VERIFY_REGISTERED_PRIVATE_PATHS[$target]-}" ]] || continue
    remove_registered_private_path "$target" || step_status=$?
    (( step_status == 0 || status != 0 )) || status=$step_status
    step_status=0
  done
  return "$status"
}

# Runs an output-producing command in the current shell and returns its complete output
# through a caller-owned variable. The private file keeps diagnostics off command
# substitutions while preserving any ownership state the command records.
capture_private_output() {
  local capture_destination="$1"
  local capture_previous_private_directory="${VERIFY_PRIVATE_DIRECTORY-}"
  local capture_root capture_file capture_value=''
  local capture_status=0 capture_cleanup_status=0 capture_step_status=0
  shift
  [[ "$capture_destination" =~ ^[A-Za-z_][A-Za-z0-9_]*$ ]] \
    || verify_harness_diagnostic 'private capture destination is invalid' \
    || return $?
  create_registered_private_directory command-capture || return $?
  capture_root="$VERIFY_PRIVATE_DIRECTORY"
  capture_file="$capture_root/output"
  if ! : >"$capture_file" || ! chmod 600 "$capture_file"; then
    remove_registered_private_path "$capture_root" || true
    VERIFY_PRIVATE_DIRECTORY="$capture_previous_private_directory"
    return 1
  fi

  "$@" >"$capture_file" 2>&1 || capture_status=$?
  capture_value="$(<"$capture_file")"
  printf -v "$capture_destination" '%s' "$capture_value"

  remove_registered_private_file "$capture_root" "$capture_file" \
    || capture_cleanup_status=$?
  remove_registered_private_path "$capture_root" || capture_step_status=$?
  (( capture_step_status == 0 || capture_cleanup_status != 0 )) \
    || capture_cleanup_status=$capture_step_status
  VERIFY_PRIVATE_DIRECTORY="$capture_previous_private_directory"
  (( capture_status != 0 )) && return "$capture_status"
  (( capture_cleanup_status == 0 )) || return "$capture_cleanup_status"
}

capture_candidate_tree() {
  local repository="$1" commit tree
  commit="$(
    GIT_NO_REPLACE_OBJECTS=1 git -C "$repository" rev-parse \
      --verify --quiet --end-of-options 'HEAD^{commit}'
  )" || verify_harness_diagnostic 'candidate commit could not be resolved' || return $?
  tree="$(
    GIT_NO_REPLACE_OBJECTS=1 git -C "$repository" rev-parse \
      --verify --quiet --end-of-options "${commit}^{tree}"
  )" || verify_harness_diagnostic 'candidate tree could not be resolved' || return $?
  [[ "$commit" =~ ^[0-9a-f]{40}$ && "$tree" =~ ^[0-9a-f]{40}$ ]] \
    || verify_harness_diagnostic 'candidate Git identity is invalid' \
    || return $?
  VERIFY_CANDIDATE_COMMIT="$commit"
  VERIFY_CANDIDATE_TREE="$tree"
}

materialize_candidate_tree() {
  local repository="$1" root entry metadata mode type object extra relative target parent
  local link_target read_status=0
  [[ "$VERIFY_CANDIDATE_TREE" =~ ^[0-9a-f]{40}$ ]] \
    || verify_harness_diagnostic 'candidate tree was not captured before materialization' \
    || return $?
  create_registered_private_directory source-capsule || return $?
  root="$VERIFY_PRIVATE_DIRECTORY"
  VERIFY_SOURCE_CAPSULE_ROOT="$root"
  VERIFY_SOURCE_INVENTORY="$root/candidate-tree.inventory"
  VERIFY_SOURCE_CAPSULE="$root/snapshot"
  mkdir "$VERIFY_SOURCE_CAPSULE" || return $?
  chmod 700 "$VERIFY_SOURCE_CAPSULE" || return $?
  GIT_NO_REPLACE_OBJECTS=1 git -C "$repository" ls-tree \
    -rz --full-tree "$VERIFY_CANDIDATE_TREE" >"$VERIFY_SOURCE_INVENTORY" 2>/dev/null \
    || verify_harness_diagnostic 'candidate tree inventory failed' \
    || return $?
  while IFS= read -r -d '' entry; do
    metadata="${entry%%$'\t'*}"
    relative="${entry#*$'\t'}"
    extra=''
    read -r mode type object extra <<<"$metadata"
    [[ "$metadata" != "$entry" && -z "$extra" && "$type" == blob \
      && "$object" =~ ^[0-9a-f]{40}$ \
      && "$relative" != /* && -n "$relative" ]] \
      || verify_harness_diagnostic 'candidate tree inventory is invalid' \
      || return $?
    case "/$relative/" in
      *'/../'*|*'/./'*|*'//'*)
        verify_harness_diagnostic 'candidate tree inventory is invalid'
        return $?
        ;;
    esac
    target="$VERIFY_SOURCE_CAPSULE/$relative"
    parent="${target%/*}"
    mkdir -p -- "$parent" || return $?
    [[ ! -e "$target" && ! -L "$target" ]] \
      || verify_harness_diagnostic 'candidate tree inventory is invalid' \
      || return $?
    case "$mode" in
      100644|100755)
        GIT_NO_REPLACE_OBJECTS=1 git -C "$repository" cat-file blob "$object" \
          >"$target" 2>/dev/null \
          || verify_harness_diagnostic 'candidate blob materialization failed' \
          || return $?
        if [[ "$mode" == 100755 ]]; then chmod 755 "$target"; else chmod 644 "$target"; fi
        ;;
      120000)
        GIT_NO_REPLACE_OBJECTS=1 git -C "$repository" cat-file blob "$object" \
          >"$root/link-target" 2>/dev/null \
          || verify_harness_diagnostic 'candidate blob materialization failed' \
          || return $?
        read_status=0
        IFS= read -r -d '' link_target <"$root/link-target" || read_status=$?
        (( read_status == 1 )) \
          || verify_harness_diagnostic 'candidate symlink target is invalid' \
          || return $?
        ln -s -- "$link_target" "$target" \
          || verify_harness_diagnostic 'candidate symlink materialization failed' \
          || return $?
        rm -f -- "$root/link-target" || return $?
        ;;
      *)
        verify_harness_diagnostic 'candidate tree mode is unsupported'
        return $?
        ;;
    esac
  done <"$VERIFY_SOURCE_INVENTORY"
  rm -f -- "$VERIFY_SOURCE_INVENTORY" || return $?
  [[ ! -e "$VERIFY_SOURCE_INVENTORY" ]] \
    || verify_harness_diagnostic 'candidate tree inventory remained after materialization' \
    || return $?
  verify_materialized_candidate_tree "$repository"
}

verify_materialized_candidate_tree() {
  local repository="$1" root entry metadata mode type object extra relative target actual
  local mode_value link_target inventory actual_inventory parent count=0 expected_count=0
  local -A expected_paths=() expected_directories=()
  [[ "$VERIFY_CANDIDATE_TREE" =~ ^[0-9a-f]{40}$ && -d "$VERIFY_SOURCE_CAPSULE" \
    && -d "$VERIFY_SOURCE_CAPSULE_ROOT" ]] \
    || verify_harness_diagnostic 'candidate capsule is unavailable for inventory verification' \
    || return $?
  root="$VERIFY_SOURCE_CAPSULE_ROOT"
  inventory="$root/expected-tree.inventory"
  actual_inventory="$root/materialized-tree.inventory"
  GIT_NO_REPLACE_OBJECTS=1 git -C "$repository" ls-tree \
    -rz --full-tree "$VERIFY_CANDIDATE_TREE" >"$inventory" 2>/dev/null \
    || verify_harness_diagnostic 'candidate capsule inventory could not be verified' \
    || return $?
  while IFS= read -r -d '' entry; do
    metadata="${entry%%$'\t'*}"
    relative="${entry#*$'\t'}"
    extra=''
    read -r mode type object extra <<<"$metadata"
    [[ "$metadata" != "$entry" && -z "$extra" && "$type" == blob \
      && "$object" =~ ^[0-9a-f]{40}$ && -n "$relative" ]] \
      || verify_harness_diagnostic 'candidate capsule inventory does not match captured tree' \
      || return $?
    expected_paths["$relative"]=1
    expected_count=$((expected_count + 1))
    parent="${relative%/*}"
    while [[ "$parent" != "$relative" && "$parent" != . ]]; do
      expected_directories["$parent"]=1
      relative="$parent"
      parent="${relative%/*}"
    done
    relative="${entry#*$'\t'}"
    target="$VERIFY_SOURCE_CAPSULE/$relative"
    case "$mode" in
      100644|100755)
        [[ -f "$target" && ! -L "$target" ]] \
          || verify_harness_diagnostic 'candidate capsule inventory does not match captured tree' \
          || return $?
        mode_value="$(stat -c '%a' -- "$target" 2>/dev/null)" \
          || verify_harness_diagnostic 'candidate capsule inventory does not match captured tree' \
          || return $?
        [[ "$mode_value" == "${mode#100}" ]] \
          || verify_harness_diagnostic 'candidate capsule inventory does not match captured tree' \
          || return $?
        actual="$(git -C "$repository" hash-object --no-filters -- "$target" 2>/dev/null)" \
          || verify_harness_diagnostic 'candidate capsule inventory does not match captured tree' \
          || return $?
        ;;
      120000)
        [[ -L "$target" ]] \
          || verify_harness_diagnostic 'candidate capsule inventory does not match captured tree' \
          || return $?
        link_target="$(readlink --no-newline -- "$target"; printf '\001')" \
          || verify_harness_diagnostic 'candidate capsule inventory does not match captured tree' \
          || return $?
        link_target="${link_target%$'\001'}"
        actual="$(printf '%s' "$link_target" | git -C "$repository" hash-object --stdin)" \
          || verify_harness_diagnostic 'candidate capsule inventory does not match captured tree' \
          || return $?
        ;;
      *)
        verify_harness_diagnostic 'candidate capsule inventory does not match captured tree'
        return $?
        ;;
    esac
    [[ "$actual" == "$object" ]] \
      || verify_harness_diagnostic 'candidate capsule inventory does not match captured tree' \
      || return $?
  done <"$inventory"
  find -P "$VERIFY_SOURCE_CAPSULE" -mindepth 1 -print0 >"$actual_inventory" 2>/dev/null \
    || verify_harness_diagnostic 'candidate capsule inventory could not be verified' \
    || return $?
  while IFS= read -r -d '' target; do
    relative="${target#"$VERIFY_SOURCE_CAPSULE/"}"
    if [[ -d "$target" && ! -L "$target" ]]; then
      [[ -n "${expected_directories[$relative]+present}" ]] \
        || verify_harness_diagnostic 'candidate capsule inventory does not match captured tree' \
        || return $?
    else
      [[ -n "${expected_paths[$relative]+present}" ]] \
        || verify_harness_diagnostic 'candidate capsule inventory does not match captured tree' \
        || return $?
      count=$((count + 1))
    fi
  done <"$actual_inventory"
  rm -f -- "$inventory" "$actual_inventory" || return $?
  (( count == expected_count )) \
    || verify_harness_diagnostic 'candidate capsule inventory does not match captured tree'
}

resolve_trusted_file_anchor() {
  local repository="$1" file="$2" head additions deletions merge_status=0
  VERIFY_TRUSTED_FILE_ANCHOR=''
  [[ "$file" =~ ^[A-Za-z0-9._/-]+$ && "$file" != -* && "$file" != *'..'* ]] \
    || verify_harness_diagnostic 'trusted file path is invalid' \
    || return $?
  head="$(
    GIT_NO_REPLACE_OBJECTS=1 git -C "$repository" rev-parse \
      --verify --quiet --end-of-options 'HEAD^{commit}'
  )" || verify_harness_diagnostic 'trusted history HEAD could not be resolved' || return $?
  additions="$(
    GIT_NO_REPLACE_OBJECTS=1 git -C "$repository" log \
      --no-renames --first-parent --format='%H' --diff-filter=A "$head" -- "$file"
  )" || verify_harness_diagnostic 'trusted history additions could not be read' || return $?
  deletions="$(
    GIT_NO_REPLACE_OBJECTS=1 git -C "$repository" log \
      --no-renames --first-parent --format='%H' --diff-filter=D "$head" -- "$file"
  )" || verify_harness_diagnostic 'trusted history deletions could not be read' || return $?
  [[ "$additions" =~ ^[0-9a-f]{40}$ && -z "$deletions" ]] \
    || verify_harness_diagnostic 'trusted file was deleted, re-added, or added ambiguously' \
    || return $?
  GIT_NO_REPLACE_OBJECTS=1 git -C "$repository" merge-base --is-ancestor "$additions" "$head" \
    || merge_status=$?
  (( merge_status == 0 )) \
    || verify_harness_diagnostic 'trusted file anchor is outside candidate ancestry' \
    || return $?
  GIT_NO_REPLACE_OBJECTS=1 git -C "$repository" cat-file -e "$head:$file" 2>/dev/null \
    || verify_harness_diagnostic 'trusted file is absent from the candidate' \
    || return $?
  VERIFY_TRUSTED_FILE_ANCHOR="$additions"
}

read_trusted_file_at_anchor() {
  local repository="$1" file="$2"
  [[ "$VERIFY_TRUSTED_FILE_ANCHOR" =~ ^[0-9a-f]{40}$ ]] \
    || verify_harness_diagnostic 'trusted file anchor was not resolved' \
    || return $?
  VERIFY_TRUSTED_FILE_CONTENT="$(
    GIT_NO_REPLACE_OBJECTS=1 git -C "$repository" show \
      --no-ext-diff --no-textconv "${VERIFY_TRUSTED_FILE_ANCHOR}:$file"
  )" || verify_harness_diagnostic 'trusted file content could not be read' || return $?
}

read_changed_paths_since_trusted_anchor() {
  local repository="$1" candidate="$2" canonical encoded merge_status=0
  unset VERIFY_TRUSTED_CHANGED_PATHS
  VERIFY_TRUSTED_CHANGED_PATHS_ENCODED='hex-v1:'
  [[ "$VERIFY_TRUSTED_FILE_ANCHOR" =~ ^[0-9a-f]{40}$ ]] \
    || verify_harness_diagnostic 'trusted file anchor was not resolved' \
    || return $?
  [[ "$candidate" =~ ^[0-9a-f]{40}$ ]] \
    || verify_harness_diagnostic 'trusted range candidate is invalid' \
    || return $?
  canonical="$(
    GIT_NO_REPLACE_OBJECTS=1 git -C "$repository" rev-parse \
      --verify --quiet --end-of-options "${candidate}^{commit}"
  )" || verify_harness_diagnostic 'trusted range candidate is not a commit' || return $?
  [[ "$canonical" == "$candidate" ]] \
    || verify_harness_diagnostic 'trusted range candidate is not canonical' \
    || return $?
  GIT_NO_REPLACE_OBJECTS=1 git -C "$repository" merge-base \
    --is-ancestor "$VERIFY_TRUSTED_FILE_ANCHOR" "$candidate" \
    || merge_status=$?
  case "$merge_status" in
    0) ;;
    1) verify_harness_diagnostic 'trusted file anchor is outside candidate ancestry'; return $? ;;
    *) verify_harness_diagnostic 'trusted range ancestry could not be determined'; return $? ;;
  esac
  encoded="$(
    GIT_NO_REPLACE_OBJECTS=1 git -C "$repository" diff \
      --no-renames --no-ext-diff --no-textconv --name-only -z \
      "$VERIFY_TRUSTED_FILE_ANCHOR" "$candidate" -- \
      | od -An -v -tx1 \
      | tr -d ' \n'
  )" || verify_harness_diagnostic 'trusted range changes could not be read' || return $?
  [[ "$encoded" =~ ^[0-9a-f]*$ ]] \
    || verify_harness_diagnostic 'trusted range changes could not be encoded' \
    || return $?
  VERIFY_TRUSTED_CHANGED_PATHS_ENCODED="hex-v1:$encoded"
}

validate_agent_eval_manifest() {
  local manifest="$1" line id parent commit reconstructed
  local -A seen_ids=()
  unset VERIFY_EVAL_MANIFEST_IDS VERIFY_EVAL_MANIFEST_PARENTS VERIFY_EVAL_MANIFEST_COMMITS
  declare -ga VERIFY_EVAL_MANIFEST_IDS=()
  declare -ga VERIFY_EVAL_MANIFEST_PARENTS=()
  declare -ga VERIFY_EVAL_MANIFEST_COMMITS=()
  [[ -n "$manifest" && "$manifest" != *$'\r'* ]] \
    || verify_harness_diagnostic 'agent-eval manifest is invalid' \
    || return $?
  while IFS= read -r line; do
    IFS=$'\t' read -r id parent commit <<<"$line"
    reconstructed="$id"$'\t'"$parent"$'\t'"$commit"
    [[ "$line" == "$reconstructed" ]] \
      || verify_harness_diagnostic 'agent-eval manifest is invalid' \
      || return $?
    [[ "$id" =~ ^[a-z0-9][a-z0-9-]{0,63}$ ]] \
      || verify_harness_diagnostic 'agent-eval manifest ID is invalid' \
      || return $?
    [[ "$parent" =~ ^[0-9a-f]{40}$ && "$commit" =~ ^[0-9a-f]{40}$ ]] \
      || verify_harness_diagnostic 'agent-eval manifest revision is invalid' \
      || return $?
    [[ -z "${seen_ids[$id]+present}" ]] \
      || verify_harness_diagnostic 'agent-eval manifest ID is duplicated' \
      || return $?
    seen_ids["$id"]=1
    VERIFY_EVAL_MANIFEST_IDS+=("$id")
    VERIFY_EVAL_MANIFEST_PARENTS+=("$parent")
    VERIFY_EVAL_MANIFEST_COMMITS+=("$commit")
  done <<<"$manifest"
  (( ${#VERIFY_EVAL_MANIFEST_IDS[@]} > 0 )) \
    || verify_harness_diagnostic 'agent-eval manifest is empty'
}

validate_agent_eval_git_case() {
  local repository="$1" candidate="$2" parent="$3" commit="$4"
  local canonical_candidate canonical_parent canonical_commit parents merge_status=0
  [[ "$candidate" =~ ^[0-9a-f]{40}$ && "$parent" =~ ^[0-9a-f]{40}$ \
    && "$commit" =~ ^[0-9a-f]{40}$ ]] \
    || verify_harness_diagnostic 'agent-eval Git revision is invalid' \
    || return $?
  canonical_candidate="$(
    GIT_NO_REPLACE_OBJECTS=1 git -C "$repository" rev-parse \
      --verify --quiet --end-of-options "${candidate}^{commit}"
  )" || verify_harness_diagnostic 'agent-eval candidate is not a commit' || return $?
  canonical_parent="$(
    GIT_NO_REPLACE_OBJECTS=1 git -C "$repository" rev-parse \
      --verify --quiet --end-of-options "${parent}^{commit}"
  )" || verify_harness_diagnostic 'agent-eval parent is not a commit' || return $?
  canonical_commit="$(
    GIT_NO_REPLACE_OBJECTS=1 git -C "$repository" rev-parse \
      --verify --quiet --end-of-options "${commit}^{commit}"
  )" || verify_harness_diagnostic 'agent-eval candidate case is not a commit' || return $?
  [[ "$canonical_candidate" == "$candidate" && "$canonical_parent" == "$parent" \
    && "$canonical_commit" == "$commit" ]] \
    || verify_harness_diagnostic 'agent-eval Git revision is not canonical' \
    || return $?
  parents="$(
    GIT_NO_REPLACE_OBJECTS=1 git -C "$repository" show \
      --no-ext-diff --no-textconv -s --format='%P' "$commit" --
  )" || verify_harness_diagnostic 'agent-eval commit parents could not be read' || return $?
  [[ "$parents" == "$parent" ]] \
    || verify_harness_diagnostic 'agent-eval commit does not have the exact sole parent' \
    || return $?
  GIT_NO_REPLACE_OBJECTS=1 git -C "$repository" merge-base --is-ancestor "$commit" "$candidate" \
    || merge_status=$?
  case "$merge_status" in
    0) ;;
    1) verify_harness_diagnostic 'agent-eval commit is absent from candidate ancestry'; return $? ;;
    *) verify_harness_diagnostic 'agent-eval ancestry could not be determined'; return $? ;;
  esac
}

read_agent_eval_git_case_evidence() {
  local repository="$1" candidate="$2" parent="$3" commit="$4" stats
  VERIFY_EVAL_FOCUSED_COMMIT=''
  VERIFY_EVAL_CANDIDATE_PRESENT=''
  VERIFY_EVAL_GIT_STATS=''
  validate_agent_eval_git_case "$repository" "$candidate" "$parent" "$commit" || return $?
  stats="$(
    GIT_NO_REPLACE_OBJECTS=1 git -C "$repository" diff \
      --no-renames --no-ext-diff --no-textconv --numstat "$parent" "$commit" -- \
      | awk '
        function production(file, app_source, delivery_source) {
          app_source = file ~ /^apps\/(server|web)\/src\// && file !~ /\/generated\// && file !~ /\.(test|spec)\./
          delivery_source = file ~ /^scripts\/.*\.(js|sh)$/ && file !~ /\.test\.js$/
          return app_source || delivery_source
        }
        {
          added = ($1 == "-" ? 0 : $1)
          deleted = ($2 == "-" ? 0 : $2)
          files += 1
          insertions += added
          deletions += deleted
          if (production($3)) production_insertions += added
        }
        END {
          printf "%d\t%d\t%d\t%d", files, insertions, deletions, production_insertions
        }
      '
  )" || verify_harness_diagnostic 'agent-eval Git statistics could not be read' || return $?
  [[ "$stats" =~ ^[0-9]+$'\t'[0-9]+$'\t'[0-9]+$'\t'[0-9]+$ ]] \
    || verify_harness_diagnostic 'agent-eval Git statistics are invalid' \
    || return $?
  VERIFY_EVAL_FOCUSED_COMMIT=1
  VERIFY_EVAL_CANDIDATE_PRESENT=1
  VERIFY_EVAL_GIT_STATS="$stats"
}

collect_agent_eval_git_evidence_from_manifest() {
  local repository="$1" candidate="$2" manifest="$3" index id parent commit evidence=''
  VERIFY_EVAL_GIT_EVIDENCE=''
  validate_agent_eval_manifest "$manifest" || return $?
  for index in "${!VERIFY_EVAL_MANIFEST_IDS[@]}"; do
    validate_agent_eval_git_case \
      "$repository" "$candidate" \
      "${VERIFY_EVAL_MANIFEST_PARENTS[$index]}" "${VERIFY_EVAL_MANIFEST_COMMITS[$index]}" \
      || return $?
  done
  for index in "${!VERIFY_EVAL_MANIFEST_IDS[@]}"; do
    id="${VERIFY_EVAL_MANIFEST_IDS[$index]}"
    parent="${VERIFY_EVAL_MANIFEST_PARENTS[$index]}"
    commit="${VERIFY_EVAL_MANIFEST_COMMITS[$index]}"
    read_agent_eval_git_case_evidence "$repository" "$candidate" "$parent" "$commit" \
      || return $?
    evidence+="$id"$'\t'"$VERIFY_EVAL_FOCUSED_COMMIT"$'\t'
    evidence+="$VERIFY_EVAL_CANDIDATE_PRESENT"$'\t'"$VERIFY_EVAL_GIT_STATS"$'\n'
  done
  VERIFY_EVAL_GIT_EVIDENCE="$evidence"
}
