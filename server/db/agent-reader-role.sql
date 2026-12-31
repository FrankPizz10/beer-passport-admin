-- Optional bootstrap for a NEW dedicated role. Run only in an authorized
-- environment after review. No password is embedded or assigned here.
-- Fails if the role already exists. Never grant it to an Admin identity.
\set ON_ERROR_STOP on
BEGIN;
CREATE ROLE beerpassport_agent_reader LOGIN NOINHERIT NOSUPERUSER NOCREATEDB
  NOCREATEROLE NOREPLICATION NOBYPASSRLS;
ALTER ROLE beerpassport_agent_reader SET default_transaction_read_only = on;
GRANT USAGE ON SCHEMA public TO beerpassport_agent_reader;
GRANT SELECT (id, name, brewery_id, style_id, cat_id, abv, ibu, srm, upc, discontinued, archived_at)
  ON beers TO beerpassport_agent_reader;
GRANT SELECT (id, name, city, state, country, archived_at) ON breweries TO beerpassport_agent_reader;
GRANT SELECT (id, style_name, cat_id, archived_at) ON styles TO beerpassport_agent_reader;
GRANT SELECT (id, cat_name, archived_at) ON categories TO beerpassport_agent_reader;
GRANT SELECT (id, slug, source, bundle_sha256, candidates_sha256, record_count, status)
  ON discovery_batches TO beerpassport_agent_reader;
GRANT SELECT (id, batch_id, candidate_key, payload, name, brewery_name, style, abv, ibu, barcode,
  description, source, source_record_id, origin_bucket, origin_evidence, review_status, hold_reason, dedupe_outcome,
  matched_beer_id, duplicate_of_candidate_id) ON discovery_candidates TO beerpassport_agent_reader;
GRANT SELECT (id, candidate_id, pair_id, decision, from_status, to_status, reason, created_at)
  ON discovery_decisions TO beerpassport_agent_reader;
GRANT SELECT (id, candidate_id, intent, created_at) ON discovery_review_intents TO beerpassport_agent_reader;
GRANT SELECT (id, batch_id, candidate_id, candidate_id_b, external_ref, comparison, method, score, status, decided_at)
  ON discovery_candidate_pairs TO beerpassport_agent_reader;
GRANT SELECT (id, batch_id, sha256, record_count, status, approved_sha256, imported_at)
  ON discovery_import_manifests TO beerpassport_agent_reader;
GRANT SELECT (id, manifest_id, action, note) ON discovery_manifest_events TO beerpassport_agent_reader;
-- Install or update the metadata-only view in this transaction.
\ir agent-catalog-artwork-view.sql
GRANT SELECT ON public.agent_catalog_artwork TO beerpassport_agent_reader;
COMMIT;
