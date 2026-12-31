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
  VALUES (1, 1, 'one', '{"private":"secret-fixture","producer_city":"Test City","producer_country":"US"}', 'Synthetic Beer', 'Synthetic Brewery', 'fixture', 'one', 'synthetic beer'),
         (2, 2, 'two', '{}', 'Rival Beer', 'Synthetic Brewery', 'fixture', 'two', 'rival beer');
UPDATE discovery_candidates SET origin_evidence = '[{"signal":"manufacturing","value":"US","private":"secret-fixture"}]' WHERE id = 1;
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
-- All storage references below are synthetic and never exported.
INSERT INTO artwork_assets (id, role, title) VALUES
  (1, 'scene', 'Incomplete scene'), (2, 'scene', 'Global scene'), (3, 'glassware', 'Global glass');
INSERT INTO artwork_versions (id, asset_id, version_number, master_sha256, width, height, status)
  VALUES (1, 1, 1, repeat('a', 64), 10, 10, 'published'),
         (2, 2, 1, repeat('b', 64), 10, 10, 'published'),
         (3, 3, 1, repeat('c', 64), 10, 10, 'published');
INSERT INTO artwork_variants (id, version_id, variant, master_sha256, width, height, alpha_channel)
  VALUES (1, 1, 'day', repeat('a', 64), 10, 10, false),
         (2, 2, 'day', repeat('b', 64), 10, 10, false),
         (3, 3, 'transparent', repeat('c', 64), 10, 10, true);
INSERT INTO artwork_derivatives (id, variant_id, slot_class, width, height, format, byte_size, sha256, storage_ref)
  VALUES (1, 1, 'beer.scene', 10, 10, 'png', 10, repeat('a', 64), 'invalid-fixture-reference'),
         (2, 2, 'beer.scene', 10, 10, 'png', 10, repeat('b', 64),
           'artwork/assets/2/versions/2/derivatives/day/beer_scene/10/' || repeat('b', 64)),
         (3, 3, 'beer.glassware', 10, 10, 'png', 10, repeat('c', 64),
           'artwork/assets/3/versions/3/derivatives/transparent/beer_glassware/10/' || repeat('c', 64));
INSERT INTO artwork_assignments (id, role, beer_id, style_id, category_id, global_slot, asset_id, version_id, status)
  VALUES (1, 'scene', 1, NULL, NULL, NULL, 1, 1, 'published'),
         (2, 'scene', NULL, NULL, NULL, 'global.scene.default', 2, 2, 'published'),
         (3, 'glassware', NULL, NULL, NULL, 'global.glassware.default', 3, 3, 'published'),
         (4, 'scene', NULL, 1, NULL, NULL, 2, 2, 'withdrawn'),
         (5, 'scene', NULL, NULL, 2, NULL, 1, 1, 'published');
UPDATE artwork_assignments SET placement =
  '{"foreground_preference":{"anchor":"bottom_right","height_fraction":0.6,"inset_x_fraction":0.08,"inset_y_fraction":0.06},"internal_marker":"private-fixture-uid"}'
  WHERE id = 2;
UPDATE artwork_assignments SET placement =
  '{"foreground_anchor":"bottom_left","foreground_scale":1.2,"foreground_preference":{"anchor":"bottom_left"},"internal_marker":"private-fixture-uid"}'
  WHERE id = 3;
UPDATE artwork_assignments SET placement =
  '{"foreground_preference":{"anchor":"bottom_left","height_fraction":0.9,"inset_x_fraction":0.08,"inset_y_fraction":0.06}}'
  WHERE id = 5;
UPDATE discovery_candidates SET review_status = 'imported', matched_beer_id = 2 WHERE id = 2;
INSERT INTO discovery_import_manifests (id, batch_id, manifest, sha256, record_count, catalog_fingerprint, status)
  VALUES ('other-manifest', 2, '{}', 'other-hash', 1, '{}', 'imported');
INSERT INTO discovery_manifest_events (id, manifest_id, action, note)
  VALUES (2, 'other-manifest', 'import',
    '{"manifest_id":"other-manifest","sha256":"other-hash","dry_run":false,"id_assignments":[{"candidate_id":2,"beer_id":2,"brewery_id":2}]}');
