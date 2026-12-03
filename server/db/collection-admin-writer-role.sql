-- Dedicated, least-privilege writer for collection administration.
-- Apply once as a database administrator. Set credentials out of band and
-- point DATABASE_URL_COLLECTION_ADMIN_WRITE at this role. Never use the
-- migration/owner credential as the admin API's writer identity.
\set ON_ERROR_STOP on
SELECT current_database() AS dbname \gset

BEGIN;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'beerpassport_collection_admin_writer') THEN
    CREATE ROLE beerpassport_collection_admin_writer LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS CONNECTION LIMIT 5;
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_auth_members m
    WHERE m.member = (SELECT oid FROM pg_roles WHERE rolname = 'beerpassport_collection_admin_writer')
       OR m.roleid = (SELECT oid FROM pg_roles WHERE rolname = 'beerpassport_collection_admin_writer')
  ) THEN
    RAISE EXCEPTION 'collection admin writer has role memberships; remove them before applying this script';
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_shdepend
    WHERE refclassid = 'pg_authid'::regclass
      AND refobjid = (SELECT oid FROM pg_roles WHERE rolname = 'beerpassport_collection_admin_writer')
      AND deptype = 'o'
  ) THEN
    RAISE EXCEPTION 'collection admin writer owns database objects; reassign ownership before applying this script';
  END IF;
END $$;

ALTER ROLE beerpassport_collection_admin_writer LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS CONNECTION LIMIT 5;
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM beerpassport_collection_admin_writer;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM beerpassport_collection_admin_writer;
REVOKE ALL ON SCHEMA public FROM beerpassport_collection_admin_writer;
GRANT CONNECT ON DATABASE :"dbname" TO beerpassport_collection_admin_writer;
GRANT USAGE ON SCHEMA public TO beerpassport_collection_admin_writer;

GRANT SELECT ON collections, collection_beers, beers, collection_history_events TO beerpassport_collection_admin_writer;
GRANT INSERT (name, difficulty, description, created_at, updated_at) ON collections TO beerpassport_collection_admin_writer;
GRANT UPDATE (name, difficulty, description, updated_at, retired_at) ON collections TO beerpassport_collection_admin_writer;
GRANT INSERT, DELETE ON collection_beers TO beerpassport_collection_admin_writer;
GRANT INSERT ON collection_history_events TO beerpassport_collection_admin_writer;
GRANT USAGE ON SEQUENCE collections_id_seq, collection_beers_id_seq, collection_history_events_id_seq TO beerpassport_collection_admin_writer;
COMMIT;
