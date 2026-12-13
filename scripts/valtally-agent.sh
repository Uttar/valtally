#!/bin/sh
# POSIX shell: macOS's system shell and Linux need only Docker Compose v2.
set -eu
valtally_checkout=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd -P)
compose() {
  if [ -n "${VALTALLY_AGENT_SOURCE_DIR:-}" ]; then
    docker compose -f "${VALTALLY_COMPOSE_FILE:-$valtally_checkout/compose.yaml}" \
      -f "$valtally_checkout/compose.agent.yaml" \
      -f "$valtally_checkout/compose.agent.sources.yaml" "$@"
  else
    docker compose -f "${VALTALLY_COMPOSE_FILE:-$valtally_checkout/compose.yaml}" \
      -f "$valtally_checkout/compose.agent.yaml" "$@"
  fi
}
local_console() {
  # Local daemon access is the authority, never an HTTP header or client IP.
  # Explicit remote contexts and custom Compose deployments stay on the PAT path.
  [ -z "${VALTALLY_COMPOSE_FILE:-}" ] || { printf '%s\n' 'Local setup requires the localhost Compose deployment.' >&2; return 1; }
  if [ -n "${DOCKER_CONTEXT:-}" ]; then
    valtally_endpoint=$(docker context inspect "$DOCKER_CONTEXT" --format '{{.Endpoints.docker.Host}}')
  elif [ -n "${DOCKER_HOST:-}" ]; then
    valtally_endpoint=$DOCKER_HOST
  else
    valtally_endpoint=$(docker context inspect --format '{{.Endpoints.docker.Host}}')
  fi
  case "$valtally_endpoint" in unix://*|npipe://*) ;; *) printf '%s\n' 'Local setup requires a local Docker socket.' >&2; return 1 ;; esac
}
# Match the owner for private Linux bind-mounted files; Docker Desktop maps the
# same IDs inside its Linux VM. Socket permissions remain private to this user.
VALTALLY_AGENT_UID=${VALTALLY_AGENT_UID:-$(id -u)}
VALTALLY_AGENT_GID=${VALTALLY_AGENT_GID:-$(id -g)}
VALTALLY_AGENT_BUILD_CONTEXT=$valtally_checkout
export VALTALLY_AGENT_UID VALTALLY_AGENT_GID VALTALLY_AGENT_BUILD_CONTEXT
command=${1:-help}
[ "$#" -eq 0 ] || shift
case "$command" in
  up) compose up --build -d --no-deps agent "$@" ;;
  setup-local)
    local_console
    compose exec -T app /bin/sh /local/application.sh local-agent setup "$@"
    ;;
  connect-local)
    local_console
    if compose exec -T agent node /opt/valtally/local-connect.js --probe >/dev/null 2>&1; then
      printf '%s\n' 'Helper already connected. Reuse it, or disconnect-local before changing source selection.' >&2
      exit 1
    fi
    compose up --build -d --no-deps agent
    # Both streams remain inside this pipeline. The model sees only the receiver's
    # bounded status, never the credential. No xtrace, tee, files or env transport.
    compose exec -T app /bin/sh -c 'exec 3>&1; exec /bin/sh /local/application.sh local-agent grant' |
      compose exec -T agent node /opt/valtally/local-connect.js "$@"
    ;;
  disconnect-local)
    local_console
    compose exec -T app /bin/sh /local/application.sh local-agent revoke
    compose stop agent
    ;;
  connect) compose exec agent node /opt/valtally/connect.js "$@" ;;
  stop) compose stop agent ;;
  help|--help|-h)
    printf '%s\n' 'Usage: valtally-agent.sh setup-local [--currency CODE --timezone ZONE --locale en|ru] | connect-local [--sources JSON] [--source-profile /sources/profile.json] | disconnect-local | HELPER_COMMAND [OPTIONS]' \
      'Local Docker setup and connection need no manual token. Remote/SaaS access retains up + connect --space-id UUID with a private token prompt.' \
      'Service credentials stay outside chat, arguments and environment. disconnect-local revokes local grants and stops the helper.'
    ;;
  serve) printf '%s\n' 'Use connect in your private terminal.' >&2; exit 1 ;;
  *) compose exec -T agent node /opt/valtally/scripts/helper.ts "$command" \
       --socket /run/valtally-agent/helper.sock "$@" ;;
esac
