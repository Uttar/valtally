#!/bin/sh
set -eu
set -a
. /run/valtally-local/environment
set +a
if [ "$1" = serve ]; then
    node apps/server/dist/main.js bootstrap-local
fi
exec node apps/server/dist/main.js "$@"
