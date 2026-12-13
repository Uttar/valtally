-- Cluster roles for a Valtally instance.
--
-- Migration, runtime, and dispatcher authority are separate roles. The migration role
-- owns the schema; the role that serves user traffic holds no schema-management
-- authority and cannot bypass row-level security. The dormant dispatcher can resolve
-- objects but receives no domain-table grant. No role is given a password here, so a
-- role that has not been issued one cannot authenticate at all.
--
-- Applied once when a fresh instance initialises, and by the integration harness
-- against a disposable cluster, so both prove the same provisioning.

DO $$
BEGIN
    IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'valtally_migration') THEN
        CREATE ROLE valtally_migration;
    END IF;
    IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'valtally_runtime') THEN
        CREATE ROLE valtally_runtime;
    END IF;
    IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'valtally_dispatcher') THEN
        CREATE ROLE valtally_dispatcher;
    END IF;
END
$$;

ALTER ROLE valtally_migration
    WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;

ALTER ROLE valtally_runtime
    WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;

ALTER ROLE valtally_dispatcher
    WITH LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
