-- Connect as beerpassport_collection_admin_writer. Every check must pass.
\set ON_ERROR_STOP on
DO $$
DECLARE role_name text := current_user;
BEGIN
  IF role_name <> 'beerpassport_collection_admin_writer' THEN
    RAISE EXCEPTION 'connect as beerpassport_collection_admin_writer, not %', role_name;
  END IF;
  IF NOT has_table_privilege(role_name, 'collections', 'SELECT')
     OR NOT has_column_privilege(role_name, 'collections', 'name', 'UPDATE')
     OR NOT has_column_privilege(role_name, 'collections', 'retired_at', 'UPDATE')
     OR has_table_privilege(role_name, 'collections', 'DELETE')
     OR NOT has_table_privilege(role_name, 'collection_beers', 'INSERT')
     OR NOT has_table_privilege(role_name, 'collection_beers', 'DELETE')
     OR NOT has_table_privilege(role_name, 'collection_history_events', 'INSERT')
     OR NOT has_table_privilege(role_name, 'collection_history_events', 'SELECT')
     OR has_table_privilege(role_name, 'collection_history_events', 'UPDATE')
     OR has_table_privilege(role_name, 'collection_history_events', 'DELETE')
     OR has_table_privilege(role_name, 'user_badges', 'UPDATE')
     OR has_table_privilege(role_name, 'user_badges', 'DELETE')
  THEN
    RAISE EXCEPTION 'collection admin writer privilege check failed';
  END IF;
END $$;
SELECT 'PASS: collection writer can manage collections/memberships, cannot delete collections or alter history/badges' AS result;
