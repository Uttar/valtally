-- Ownership and grants for one Valtally database.
--
-- Applied to the instance database when a fresh instance initialises, and to each
-- disposable database the integration harness creates. The statements name the
-- database through `current_database()` so that the same file provisions an instance
-- whatever the operator called it.

DO $$
BEGIN
    EXECUTE format('ALTER DATABASE %I OWNER TO valtally_migration', current_database());
    EXECUTE format('REVOKE ALL ON DATABASE %I FROM PUBLIC', current_database());
    EXECUTE format(
        'GRANT CONNECT ON DATABASE %I TO valtally_migration, valtally_runtime, valtally_dispatcher',
        current_database()
    );
END
$$;

ALTER SCHEMA public OWNER TO valtally_migration;
REVOKE ALL ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO valtally_runtime;
GRANT USAGE ON SCHEMA public TO valtally_dispatcher;

-- PostgreSQL grants EXECUTE on newly created functions to PUBLIC unless the creating
-- role changes its global default. Tables and sequences already default to no PUBLIC
-- grant; only the function default requires hardening here.
ALTER DEFAULT PRIVILEGES FOR ROLE valtally_migration
    REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;
