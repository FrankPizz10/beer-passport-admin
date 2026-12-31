# Artwork composition previews

The assignment editor previews the current draft fields before creating an
assignment. Version details also open saved draft assignments and the current
published composition for their target. Neither action publishes or changes
an assignment. A draft preview substitutes the selected version and placement
for the direct role on that target; other roles come from the published
resolver. It does not simulate inheritance for descendants of a draft target.

The authenticated `/admin/artwork/resolution` endpoint supplies published
D6B v1 surfaces and effective placement. The preview locates the matching
version and derivative in authenticated artwork metadata and uses the existing
private derivative preview API. Blob URLs are revoked on expiry, logout and
unmount. Refresh requests fresh access. Unavailable bundled keys show a safe
empty state; no substitute artwork is fetched from external URLs.

Derivative storage keys replace every dot in the slot class with an underscore,
matching Server (for example, `global.scene.default` becomes
`global_scene_default`). Global targets still require an exact match to the
supported slot and its role.

## Contract and visual review

`src/artwork/fixtures/composition-v1.json` is the synthetic fixture from
server D6B PR #93 (merge f88ba8c). The adjacent
`composition-spec-v1.json` is the serialized `compositionSpecs` export of
server `src/Artwork/composition.ts` at that revision. Review both files when
the server contract changes. The server remains the source of truth for
published composition and placement. The local specification supplies defaults
for direct draft overrides.

The browser reserves logical surface bounds, applies focal crops and contained
layers, and shows Day/Night at 320 and 390 pt. The sample text toggle exposes
text clearance on surfaces with a text-safe region. The narrow beer card
keeps the scene in the background and the foreground contained. Draft and
published modes are labelled explicitly. Stamp previews do not infer earned
status.

The browser is an approximation of native rendering. Frank still needs to
approve focal points, narrow breakpoints, stamp insets, text clearance, scrim
opacity and matte treatments against approved artwork and native renders.
Logical bundled keys require consumer bindings; unavailable keys remain empty.
