-- Provision the API runtime login after the schema migrations have been applied.
-- Run as the database owner/security operator. Set its password out of band;
-- this file intentionally contains no credential and is safe to review.
--
-- The API's API-key-protected catalog routes can mutate catalog data, so this
-- role has DML on the four catalog tables. It has no access to discovery,
-- review/audit, migration, or admin authorization tables.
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
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM beerpassport_server_runtime;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM beerpassport_server_runtime;
REVOKE ALL ON TYPE public."NotificationType" FROM beerpassport_server_runtime;

-- User and social data, collections, badge progress, and notifications.
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE
  public.users, public.user_beers, public.user_badges, public.collections,
  public.collection_beers, public.friends, public.follow_requests,
  public.notifications
TO beerpassport_server_runtime;

-- API-key-protected catalog maintenance endpoints.
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE
  public.beers, public.breweries, public.categories, public.styles
TO beerpassport_server_runtime;

-- Read-only supporting data and API key validation/creation.
GRANT SELECT ON TABLE public.beverage_images TO beerpassport_server_runtime;
GRANT SELECT, INSERT ON TABLE public.api_keys TO beerpassport_server_runtime;

GRANT USAGE ON TYPE public."NotificationType" TO beerpassport_server_runtime;

-- Only serial sequences backing tables into which the API inserts.
DO $sequences$
DECLARE
  table_name text;
  sequence_name text;
BEGIN
  FOREACH table_name IN ARRAY ARRAY[
    'users', 'user_beers', 'user_badges', 'collections', 'collection_beers',
    'friends', 'follow_requests', 'notifications', 'beers', 'breweries',
    'categories', 'styles', 'api_keys'
  ] LOOP
    sequence_name := pg_get_serial_sequence(format('public.%I', table_name), 'id');
    IF sequence_name IS NULL THEN
      RAISE EXCEPTION 'Expected serial sequence for public.%', table_name;
    END IF;
    EXECUTE format('GRANT USAGE ON SEQUENCE %s TO beerpassport_server_runtime', sequence_name);
  END LOOP;
END
$sequences$;

COMMIT;
