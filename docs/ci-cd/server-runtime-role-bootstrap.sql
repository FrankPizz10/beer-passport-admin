-- Minimal pre-migration bootstrap for the dedicated application login.
-- Run as a database owner/security operator before release preflight. It grants
-- no table, sequence, type, ownership, or role-membership privileges. Set the
-- password out of band; this file intentionally contains no credential.
BEGIN;

DO $role$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'beerpassport_server_runtime') THEN
    CREATE ROLE beerpassport_server_runtime
      LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;
  END IF;
END
$role$;

ALTER ROLE beerpassport_server_runtime
  LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;
REVOKE ALL ON DATABASE beerpassport FROM beerpassport_server_runtime;
GRANT CONNECT ON DATABASE beerpassport TO beerpassport_server_runtime;
REVOKE ALL ON SCHEMA public FROM beerpassport_server_runtime;
GRANT USAGE ON SCHEMA public TO beerpassport_server_runtime;

COMMIT;
