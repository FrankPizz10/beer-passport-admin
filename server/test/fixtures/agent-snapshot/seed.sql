-- Synthetic catalog and staging data for an isolated PostgreSQL container.
INSERT INTO categories (id, cat_name) VALUES (1, 'Synthetic category'), (2, 'Other category');
INSERT INTO styles (id, style_name, cat_id, archived_at) VALUES (1, 'Synthetic style', 1, now());
INSERT INTO breweries (id, name, descript, city, archived_at)
  VALUES (1, 'Synthetic Brewery', '', 'Test City', NULL), (2, 'Archived Brewery', '', '', now());
INSERT INTO beers (id, name, brewery_id, style_id, cat_id, upc, discontinued, archived_at)
  VALUES (1, 'Synthetic Beer', 1, 1, 2, '0012345678905', false, NULL),
         (2, 'Archived Beer', 2, 1, 1, NULL, true, now());
INSERT INTO discovery_batches (id, slug, source, manifest, bundle_sha256, candidates_sha256, record_count)
  VALUES (1, 'test-one', 'fixture', '{}', 'bundle-one', 'candidates-one', 1),
         (2, 'test-two', 'fixture', '{}', 'bundle-two', 'candidates-two', 1);
INSERT INTO discovery_candidates (id, batch_id, candidate_key, payload, name, brewery_name,
  source, source_record_id, normalized_name)
  VALUES (1, 1, 'one', '{"private":"secret-fixture"}', 'Synthetic Beer', 'Synthetic Brewery', 'fixture', 'one', 'synthetic beer'),
         (2, 2, 'two', '{}', 'Rival Beer', 'Synthetic Brewery', 'fixture', 'two', 'rival beer');
INSERT INTO discovery_candidate_pairs (id, batch_id, candidate_id, candidate_id_b, external_ref)
  VALUES (1, 2, 2, 1, NULL), (2, 1, 1, NULL, 'fixture:external');
INSERT INTO discovery_decisions (id, candidate_id, pair_id, decision, decided_by_uid)
  VALUES (1, 1, NULL, 'select', 'private-fixture-uid');
INSERT INTO discovery_review_intents (id, candidate_id, intent, decided_by_uid)
  VALUES (1, 1, '{"mode":"image_only","target_beer_id":1}', 'private-fixture-uid');
INSERT INTO discovery_import_manifests (id, batch_id, manifest, sha256, record_count, catalog_fingerprint, status)
  VALUES ('fixture-manifest', 1, '{}', 'fixture-hash', 1, '{}', 'imported');
INSERT INTO discovery_manifest_events (id, manifest_id, action, note, actor_uid)
  VALUES (1, 'fixture-manifest', 'import',
    '{"manifest_id":"fixture-manifest","sha256":"fixture-hash","dry_run":false,"id_assignments":[{"candidate_id":1,"beer_id":1,"brewery_id":1,"secret":"secret-fixture"}]}',
    'private-fixture-uid');
INSERT INTO artwork_assets (id, role, title) VALUES (1, 'beer_illustration', 'Synthetic art');
INSERT INTO artwork_versions (id, asset_id, version_number, master_sha256, width, height)
  VALUES (1, 1, 1, 'fixture-hash', 10, 10);
INSERT INTO artwork_assignments (id, role, beer_id, asset_id, version_id, status, created_by_uid)
  VALUES (1, 'beer_illustration', 1, 1, 1, 'published', 'private-fixture-uid');
UPDATE discovery_candidates SET review_status = 'imported', matched_beer_id = 2 WHERE id = 2;
INSERT INTO discovery_import_manifests (id, batch_id, manifest, sha256, record_count, catalog_fingerprint, status)
  VALUES ('other-manifest', 2, '{}', 'other-hash', 1, '{}', 'imported');
INSERT INTO discovery_manifest_events (id, manifest_id, action, note)
  VALUES (2, 'other-manifest', 'import',
    '{"manifest_id":"other-manifest","sha256":"other-hash","dry_run":false,"id_assignments":[{"candidate_id":2,"beer_id":2,"brewery_id":2}]}');
