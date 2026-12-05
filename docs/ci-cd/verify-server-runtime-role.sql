-- Run connected as beerpassport_server_runtime against the migrated database.
-- Fails closed if role attributes or object privileges drift.
DO $verify$
DECLARE
  role_record record;
  table_name text;
  sequence_name text;
BEGIN
  SELECT rolcanlogin, rolsuper, rolcreatedb, rolcreaterole, rolinherit,
         rolreplication, rolbypassrls
    INTO role_record FROM pg_roles WHERE rolname = current_user;
  IF NOT FOUND OR current_user <> 'beerpassport_server_runtime'
     OR NOT role_record.rolcanlogin OR role_record.rolsuper
     OR role_record.rolcreatedb OR role_record.rolcreaterole
     OR role_record.rolinherit OR role_record.rolreplication
     OR role_record.rolbypassrls THEN
    RAISE EXCEPTION 'Unexpected runtime role identity or attributes';
  END IF;
  IF has_schema_privilege(current_user, 'public', 'CREATE') THEN
    RAISE EXCEPTION 'Runtime role unexpectedly has CREATE on public';
  END IF;
  IF NOT has_database_privilege(current_user, current_database(), 'CONNECT')
     OR has_database_privilege(current_user, current_database(), 'CREATE') THEN
    RAISE EXCEPTION 'Unexpected database privileges';
  END IF;
  IF NOT has_schema_privilege(current_user, 'public', 'USAGE') THEN
    RAISE EXCEPTION 'Runtime role lacks public schema USAGE';
  END IF;

  FOREACH table_name IN ARRAY ARRAY[
    'users', 'user_beers', 'user_badges', 'collections', 'collection_beers',
    'friends', 'follow_requests', 'notifications', 'beers', 'breweries',
    'categories', 'styles'
  ] LOOP
    IF NOT has_table_privilege(current_user, format('public.%I', table_name), 'SELECT,INSERT,UPDATE,DELETE') THEN
      RAISE EXCEPTION 'Missing expected DML on public.%', table_name;
    END IF;
    IF has_table_privilege(current_user, format('public.%I', table_name), 'TRUNCATE,REFERENCES,TRIGGER') THEN
      RAISE EXCEPTION 'Unexpected extra table privilege on public.%', table_name;
    END IF;
  END LOOP;
  IF NOT has_table_privilege(current_user, 'public.beverage_images', 'SELECT')
     OR has_table_privilege(current_user, 'public.beverage_images', 'INSERT,UPDATE,DELETE')
     OR NOT has_table_privilege(current_user, 'public.api_keys', 'SELECT,INSERT')
     OR has_table_privilege(current_user, 'public.api_keys', 'UPDATE,DELETE') THEN
    RAISE EXCEPTION 'Unexpected beverage_images or api_keys privileges';
  END IF;
  IF has_table_privilege(current_user, 'public.beverage_images', 'TRUNCATE,REFERENCES,TRIGGER')
     OR has_table_privilege(current_user, 'public.api_keys', 'TRUNCATE,REFERENCES,TRIGGER') THEN
    RAISE EXCEPTION 'Unexpected extra table privileges on beverage_images or api_keys';
  END IF;

  -- Enumerate every public table so an accidental future broad grant cannot
  -- hide outside the explicit deny list below.
  FOR role_record IN
    SELECT c.relname AS object_name
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p')
  LOOP
    IF role_record.object_name <> ALL (ARRAY[
      'users', 'user_beers', 'user_badges', 'collections', 'collection_beers',
      'friends', 'follow_requests', 'notifications', 'beers', 'breweries',
      'categories', 'styles', 'beverage_images', 'api_keys'
    ]) AND has_table_privilege(current_user,
      format('public.%I', role_record.object_name),
      'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') THEN
      RAISE EXCEPTION 'Runtime role unexpectedly has rights on public.%', role_record.object_name;
    END IF;
  END LOOP;

  FOREACH sequence_name IN ARRAY ARRAY[
    'users_id_seq', 'user_beers_id_seq', 'user_badges_id_seq',
    'collections_id_seq', 'collection_beers_id_seq', 'friends_id_seq',
    'follow_requests_id_seq', 'notifications_id_seq', 'beers_id_seq',
    'breweries_id_seq', 'categories_id_seq', 'styles_id_seq', 'api_keys_id_seq'
  ] LOOP
    IF NOT has_sequence_privilege(current_user, format('public.%I', sequence_name), 'USAGE')
       OR has_sequence_privilege(current_user, format('public.%I', sequence_name), 'SELECT,UPDATE') THEN
      RAISE EXCEPTION 'Unexpected or missing sequence privilege on public.%', sequence_name;
    END IF;
  END LOOP;

  -- INSERT-capable tables need USAGE on their own serial sequence only.
  FOR sequence_name IN
    SELECT c.relname
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relkind = 'S'
  LOOP
    IF sequence_name <> ALL (ARRAY[
      'users_id_seq', 'user_beers_id_seq', 'user_badges_id_seq',
      'collections_id_seq', 'collection_beers_id_seq', 'friends_id_seq',
      'follow_requests_id_seq', 'notifications_id_seq', 'beers_id_seq',
      'breweries_id_seq', 'categories_id_seq', 'styles_id_seq', 'api_keys_id_seq'
    ]) AND has_sequence_privilege(current_user,
      format('public.%I', sequence_name), 'USAGE,SELECT,UPDATE') THEN
      RAISE EXCEPTION 'Runtime role unexpectedly has rights on sequence public.%', sequence_name;
    END IF;
  END LOOP;

  FOREACH table_name IN ARRAY ARRAY[
    'image_review_events', 'discovery_batches', 'discovery_candidates',
    'discovery_review_intents', 'discovery_candidate_pairs',
    'discovery_decisions', 'discovery_image_fetches',
    'discovery_image_decisions', 'discovery_import_manifests',
    'discovery_manifest_events', 'admin_access_grants', 'admin_access_events',
    'catalog_change_requests', 'catalog_change_events',
    'collection_history_events', 'breweries_geocode'
  ] LOOP
    IF has_table_privilege(current_user, format('public.%I', table_name), 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') THEN
      RAISE EXCEPTION 'Runtime role unexpectedly has privileges on public.%', table_name;
    END IF;
  END LOOP;
  IF NOT has_type_privilege(current_user, 'public."NotificationType"', 'USAGE') THEN
    RAISE EXCEPTION 'Missing NotificationType USAGE';
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_auth_members m
    JOIN pg_roles granted ON granted.oid = m.roleid
    JOIN pg_roles member ON member.oid = m.member
    WHERE member.rolname = current_user
  ) THEN
    RAISE EXCEPTION 'Runtime role has inherited role memberships';
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relowner = (SELECT oid FROM pg_roles WHERE rolname = current_user)
  ) THEN
    RAISE EXCEPTION 'Runtime role owns public objects';
  END IF;

  -- Exercise the harmless health-check query and expected denied access.
  PERFORM 1;
  BEGIN
    EXECUTE 'SELECT 1 FROM public.discovery_batches LIMIT 0';
    RAISE EXCEPTION 'Unexpected discovery_batches access';
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;
  RAISE NOTICE 'beerpassport_server_runtime privilege verification passed';
END
$verify$;
