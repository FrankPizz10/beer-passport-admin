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
-- The view exposes resolution metadata only. Storage references stay behind
-- the view boundary, including the canonical-key check used by the resolver.
CREATE VIEW public.agent_catalog_artwork AS
SELECT p.id, p.role, p.beer_id, p.brewery_id, p.style_id, p.category_id,
       p.global_slot, p.asset_id, p.version_id, p.status,
       v.version_number, v.status AS version_status, a.status AS asset_status,
       av.id AS variant_id, av.variant, av.alpha_channel,
       EXISTS (
         SELECT 1 FROM artwork_derivatives d
         WHERE d.variant_id = av.id AND d.format = 'png' AND d.width > 0 AND d.height > 0
           AND av.variant ~ '^[a-z0-9][a-z0-9_-]{0,63}$'
           AND replace(d.slot_class, '.', '_') ~ '^[a-z0-9][a-z0-9_-]{0,63}$'
           AND d.sha256 ~ '^[a-f0-9]{64}$'
           AND d.storage_ref = 'artwork/assets/' || p.asset_id || '/versions/' || p.version_id ||
             '/derivatives/' || av.variant || '/' || replace(d.slot_class, '.', '_') ||
             '/' || d.width || '/' || d.sha256
       ) AS has_usable_derivative
FROM artwork_assignments p
JOIN artwork_versions v ON v.id = p.version_id AND v.asset_id = p.asset_id
JOIN artwork_assets a ON a.id = p.asset_id
LEFT JOIN artwork_variants av ON av.version_id = v.id
WHERE (p.role IN ('scene', 'glassware') AND
       (p.beer_id IS NOT NULL OR p.style_id IS NOT NULL OR p.category_id IS NOT NULL OR
        (p.brewery_id IS NOT NULL AND p.role = 'scene') OR
        (p.global_slot = 'global.scene.default' AND p.role = 'scene') OR
        (p.global_slot = 'global.glassware.default' AND p.role = 'glassware')));
GRANT SELECT ON public.agent_catalog_artwork TO beerpassport_agent_reader;
COMMIT;
