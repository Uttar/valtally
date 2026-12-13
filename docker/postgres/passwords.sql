-- Issues the login passwords for the two active Valtally roles on first initialisation.
-- The dormant dispatcher receives no credential until the first worker exists.
--
-- Statement logging is disabled for this session so that neither a successful nor a
-- failing statement can write a credential into the container log, and the values are
-- read from the server process environment rather than passed on a command line where
-- any process listing would expose them. Success and failure are logged through
-- different settings, so both are closed.

SET log_statement = 'none';
SET log_min_error_statement = panic;

\getenv migration_password VALTALLY_MIGRATION_DB_PASSWORD
\getenv runtime_password VALTALLY_RUNTIME_DB_PASSWORD

ALTER ROLE valtally_migration PASSWORD :'migration_password';
ALTER ROLE valtally_runtime PASSWORD :'runtime_password';
