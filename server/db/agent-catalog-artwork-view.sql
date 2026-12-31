-- The view exposes resolution metadata only. Storage references stay behind
-- the view boundary, including the canonical-key check used by the resolver.
CREATE OR REPLACE VIEW public.agent_catalog_artwork AS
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
       ) AS has_usable_derivative,
       CASE
         WHEN p.role = 'scene' AND jsonb_typeof(pref.value) = 'object' THEN
           CASE WHEN
             pref.value - ARRAY['anchor', 'height_fraction', 'inset_x_fraction', 'inset_y_fraction'] = '{}'::jsonb
             AND pref.value->>'anchor' IN ('bottom_left', 'bottom_center', 'bottom_right')
             AND jsonb_typeof(pref.value->'height_fraction') = 'number'
             AND pref.value->'height_fraction' BETWEEN '0.3'::jsonb AND '0.8'::jsonb
             AND jsonb_typeof(pref.value->'inset_x_fraction') = 'number'
             AND pref.value->'inset_x_fraction' BETWEEN '0'::jsonb AND '0.2'::jsonb
             AND jsonb_typeof(pref.value->'inset_y_fraction') = 'number'
             AND pref.value->'inset_y_fraction' BETWEEN '0'::jsonb AND '0.2'::jsonb
           THEN pref.value ELSE NULL END
         ELSE NULL
       END AS foreground_preference,
       CASE WHEN p.role = 'glassware' AND p.placement->>'foreground_anchor'
         IN ('bottom_left', 'bottom_center', 'bottom_right', 'center')
         THEN p.placement->>'foreground_anchor' ELSE NULL END AS foreground_anchor,
       CASE WHEN p.role = 'glassware' AND jsonb_typeof(p.placement->'foreground_scale') = 'number'
         AND p.placement->'foreground_scale' BETWEEN '0.7'::jsonb AND '1.3'::jsonb
         THEN p.placement->'foreground_scale' ELSE NULL END AS foreground_scale
FROM artwork_assignments p
CROSS JOIN LATERAL (SELECT p.placement->'foreground_preference' AS value) pref
JOIN artwork_versions v ON v.id = p.version_id AND v.asset_id = p.asset_id
JOIN artwork_assets a ON a.id = p.asset_id
LEFT JOIN artwork_variants av ON av.version_id = v.id
WHERE (p.role IN ('scene', 'glassware') AND
       (p.beer_id IS NOT NULL OR p.style_id IS NOT NULL OR p.category_id IS NOT NULL OR
        (p.brewery_id IS NOT NULL AND p.role = 'scene') OR
        (p.global_slot = 'global.scene.default' AND p.role = 'scene') OR
        (p.global_slot = 'global.glassware.default' AND p.role = 'glassware')));
