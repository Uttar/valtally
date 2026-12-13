#!/bin/sh
#
# Runs once, when the database directory is first initialised, before the server
# accepts external connections. It creates the migration, runtime, and dormant
# dispatcher roles, hands ownership of the database to the migration role, and issues
# the two passwords the M0 deployment actually uses.
#
# The same roles.sql and database.sql are executed by the integration tests, so the
# role separation proven there is the separation a deployment actually gets.

set -eu

: "${VALTALLY_MIGRATION_DB_PASSWORD:?the migration role password is required}"
: "${VALTALLY_RUNTIME_DB_PASSWORD:?the runtime role password is required}"

for file in roles.sql database.sql passwords.sql; do
    psql --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" \
        --set ON_ERROR_STOP=1 --file "/provisioning/${file}"
done
