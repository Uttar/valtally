#!/bin/sh
set -eu
set -a
. /run/valtally-local/environment
set +a
exec /usr/local/bin/docker-entrypoint.sh "$@"
