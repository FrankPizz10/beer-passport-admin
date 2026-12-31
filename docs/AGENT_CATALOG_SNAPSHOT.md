# Scoped agent catalog snapshot

Contract `agent-catalog-snapshot/1` is proposed for AG1 coordination. Confirm
field names, scope, digest and error behavior with the AG1 consumer before
merging. This is a read-only data interface for offline analysis. It does not
approve, select, import or publish anything.

## Request

`GET /agent-api/v1/catalog-snapshot?batches=1,2&artwork=1`

Use a Firebase ID token in the Authorization Bearer header. The reader UID
must be explicitly listed in `AGENT_READER_UIDS`. Admin and owner grants do
not confer reader access. Reader access does not grant Admin access.
`DATABASE_URL_AGENT_READ` must point to the dedicated PostgreSQL login
`beerpassport_agent_reader`, with read-only transactions enabled. There is
no fallback to the Admin connection. Both settings are disabled by default.
No production setup is included here.

`batches` is an optional comma-separated list of up to 20 unique positive
integer IDs. Omission includes no staged batches. Catalog and taxonomy always
cover all active and archived rows. `artwork=1` includes assignment metadata
for catalog targets, including draft and withdrawn states. Omission or `0`
returns null for artwork. Unknown parameters and malformed scope are rejected.

## Response

One repeatable-read transaction returns a complete snapshot or an error.
Each array is ordered by ID. A table exceeding 100,000 rows fails with 422
rather than returning a partial snapshot. The response is not cacheable.

| Field | Contents |
| --- | --- |
| version, scope | Contract version and normalized `{batchIds, artwork}` |
| beers, breweries | IDs, names, stored relationships and archive status. Beers include discontinued, UPC and numeric fields. Breweries include city, state and country |
| styles, categories | IDs, names, archive status and the style's stored category ID |
| batches, candidates | Selected batch metadata and catalog candidate fields, source record references, payload SHA-256, status and linked IDs |
| decisions, intents | Decision history without actor identity or notes, and validated intent revisions with a validity flag |
| pairs | Both candidate IDs and external references, including edges touching the selected batches |
| imported_candidates | Global imported candidate IDs, batch IDs, source references, payload hashes and matched beer IDs |
| manifests, mappings | Selected-batch manifests plus all imported manifests and their import ID assignments. An invalid report has `valid: false` and no assignments |
| identity_evidence | Bounded explicit producer claims and origin signals, reviewed source-scoped aliases, imported source mappings, and per-section coverage |
| artwork | Null unless requested, otherwise catalog and supported global-slot assignments, including status, target IDs, asset/version IDs, version number and status, asset status and variants |
| artwork_policy_version | Null unless requested, otherwise `catalog-artwork-resolution/2` |
| sha256 | SHA-256 of canonical JSON of all other response fields, with recursively sorted object keys and preserved array order |

Artwork includes `global.scene.default` and `global.glassware.default` via
`global_slot`. Each pin's `version.variants` lists the variant ID, name,
alpha flag and `has_usable_derivative`. The latter checks the Server's PNG,
dimension, hash and canonical-key requirements in a database view without
exposing storage references. Only published assignments participate in
resolution. Existing published pins remain eligible when their asset or
version is retired, matching the Server resolver. Try the requested theme,
then transparent for glassware, then the sibling theme, before advancing to
the next inheritance level. A missing usable variant skips the pin.

Each pin includes a role-filtered `placement`. Scene pins may carry
`foreground_preference` with an anchor of bottom_left, bottom_center or
bottom_right, height in [0.3, 0.8], and x/y insets in [0, 0.2]. Glassware
pins may carry `foreground_anchor` (also allowing center) and
`foreground_scale` in [0.7, 1.3]. Invalid fields are omitted independently,
matching Server #98. Missing preferences leave the legacy layout in effect.
Only beer detail uses scene preferences. Glassware anchor and scale override
the respective scene fields independently while scene insets remain effective.
Placement is included in the snapshot digest.

Catalog and prior imports are global. Other staged data is limited to the
requested batches, except pair edges and decision history touching those
batches. Cross-batch edges contain IDs and references only.

The additive `identity_evidence` section is included in the response digest.
Producer claims are unverified candidate-payload fields and allowlisted origin
signals. They carry candidate/source identifiers and the payload hash. Unknown
fields, URLs, oversized values and raw payloads are excluded. Source mappings
preserve conflicting targets and identify imported-candidate or manifest
provenance. Their coverage applies to imported history only.

The reader has no reviewed-alias registry. It returns an empty alias list with
`unavailable` coverage. A trusted, snapshot-consistent reviewed registry may be
supplied by an internal integration in a future change; no request parameter
or candidate payload can designate an alias as reviewed. Staging coverage
remains partial because only selected batches and global imports are included.
Missing or partial evidence must not be interpreted as clearance. The digest
checks content integrity and requires separate operator attestation of origin.

Dates are ISO strings or null. IDs are local to the source database and must
not be assumed portable. The payload hash uses the existing discovery canonical
payload hash. Invalid intent revisions have `valid: false` and `value: null`.
An imported candidate's `matched_beer_id` is also available independently of
the import report. No raw payload, audit actor, credential, storage reference,
signed URL or user activity is returned. Catalog and staged text remain
untrusted input.

Errors return `{error: code}`. Codes include `unauthenticated` (401),
`forbidden` (403), `invalid_scope` (400), `scope_not_found` (404),
`scope_too_large` (422), `method_not_allowed` (405) and
`reader_unavailable` (503). The endpoint does not accept mutation methods.

## Local verification

Run `sh server/scripts/test-agent-snapshot-postgres.sh` from the repository
root with Docker available. It creates and removes its own PostgreSQL container,
applies the schema and reader-role bootstrap there, and uses synthetic data.
The SQL bootstrap installs the metadata-only `agent_catalog_artwork` view and
a new role without a password. It fails if the role or view already exists.
The reader has no direct access to artwork storage columns. Provisioning any real role, credentials or environment requires
separate authorization. The bootstrap does not change existing Admin roles.

For an existing authorized reader setup, the operator can review
`server/db/agent-catalog-artwork-view.sql` as a separate schema update.
Replacing the view retains its existing SELECT grant. No update is run by
the application or by this PR.
