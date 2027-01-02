-- Read-only privilege audit. Run as the approved operator after provisioning.
\set ON_ERROR_STOP on
BEGIN READ ONLY;
DO $audit$
DECLARE r oid;
BEGIN
  SELECT oid INTO STRICT r FROM pg_roles WHERE rolname = 'beerpassport_agent_reader';
  IF EXISTS (SELECT 1 FROM pg_roles WHERE oid = r AND
      (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls OR rolinherit))
     OR EXISTS (SELECT 1 FROM pg_auth_members WHERE member = r) THEN
    RAISE EXCEPTION 'Unexpected reader role attributes or membership';
  END IF;
  IF has_schema_privilege(r, 'public', 'CREATE') OR has_database_privilege(r, current_database(), 'CREATE') THEN
    RAISE EXCEPTION 'Unexpected create privilege';
  END IF;
  IF EXISTS (
    WITH allowed(name, columns) AS (VALUES
      ('beers', ARRAY['id','name','brewery_id','style_id','cat_id','abv','ibu','srm','upc','discontinued','archived_at']::text[]),
      ('breweries', ARRAY['id','name','city','state','country','archived_at']::text[]),
      ('styles', ARRAY['id','style_name','cat_id','archived_at']::text[]),
      ('categories', ARRAY['id','cat_name','archived_at']::text[]),
      ('discovery_batches', ARRAY['id','slug','source','bundle_sha256','candidates_sha256','record_count','status']::text[]),
      ('discovery_candidates', ARRAY['id','batch_id','candidate_key','payload','name','brewery_name','style','abv','ibu','barcode','description','source','source_record_id','origin_bucket','origin_evidence','review_status','hold_reason','dedupe_outcome','matched_beer_id','duplicate_of_candidate_id']::text[]),
      ('discovery_decisions', ARRAY['id','candidate_id','pair_id','decision','from_status','to_status','created_at']::text[]),
      ('discovery_review_intents', ARRAY['id','candidate_id','intent','created_at']::text[]),
      ('discovery_candidate_pairs', ARRAY['id','batch_id','candidate_id','candidate_id_b','external_ref','comparison','method','score','status','decided_at']::text[]),
      ('discovery_import_manifests', ARRAY['id','batch_id','sha256','record_count','status','approved_sha256','imported_at']::text[]),
      ('discovery_manifest_events', ARRAY['id','manifest_id','action','note']::text[])
    )
    SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
    LEFT JOIN allowed x ON x.name = c.relname AND n.nspname = 'public'
    WHERE n.nspname NOT IN ('pg_catalog', 'information_schema')
      AND n.nspname NOT LIKE 'pg_%' AND c.relkind IN ('r','p','v','m','f')
      AND ((has_column_privilege(r, c.oid, a.attnum, 'SELECT') AND
            NOT coalesce(a.attname = ANY(x.columns), false))
        OR has_column_privilege(r, c.oid, a.attnum, 'INSERT,UPDATE,REFERENCES')
        OR has_table_privilege(r, c.oid, 'DELETE,TRUNCATE,TRIGGER'))
  ) THEN RAISE EXCEPTION 'Unexpected table or column privilege'; END IF;
  IF EXISTS (
    WITH allowed(name, columns) AS (VALUES
      ('beers', ARRAY['id','name','brewery_id','style_id','cat_id','abv','ibu','srm','upc','discontinued','archived_at']::text[]),
      ('breweries', ARRAY['id','name','city','state','country','archived_at']::text[]),
      ('styles', ARRAY['id','style_name','cat_id','archived_at']::text[]),
      ('categories', ARRAY['id','cat_name','archived_at']::text[]),
      ('discovery_batches', ARRAY['id','slug','source','bundle_sha256','candidates_sha256','record_count','status']::text[]),
      ('discovery_candidates', ARRAY['id','batch_id','candidate_key','payload','name','brewery_name','style','abv','ibu','barcode','description','source','source_record_id','origin_bucket','origin_evidence','review_status','hold_reason','dedupe_outcome','matched_beer_id','duplicate_of_candidate_id']::text[]),
      ('discovery_decisions', ARRAY['id','candidate_id','pair_id','decision','from_status','to_status','created_at']::text[]),
      ('discovery_review_intents', ARRAY['id','candidate_id','intent','created_at']::text[]),
      ('discovery_candidate_pairs', ARRAY['id','batch_id','candidate_id','candidate_id_b','external_ref','comparison','method','score','status','decided_at']::text[]),
      ('discovery_import_manifests', ARRAY['id','batch_id','sha256','record_count','status','approved_sha256','imported_at']::text[]),
      ('discovery_manifest_events', ARRAY['id','manifest_id','action','note']::text[])
    )
    SELECT 1 FROM allowed x CROSS JOIN LATERAL unnest(x.columns) col
    WHERE NOT has_column_privilege(r, format('public.%I', x.name), col, 'SELECT')
  ) THEN RAISE EXCEPTION 'Missing required catalog privilege'; END IF;
END $audit$;
ROLLBACK;
