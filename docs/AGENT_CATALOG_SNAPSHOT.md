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
| artwork | Null unless requested, otherwise catalog-target assignment IDs, role, target IDs, asset/version IDs and status |
| sha256 | SHA-256 of canonical JSON of all other response fields, with recursively sorted object keys and preserved array order |

Catalog and prior imports are global. Other staged data is limited to the
requested batches, except pair edges and decision history touching those
batches. Cross-batch edges contain IDs and references only.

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
The SQL bootstrap creates a new role without a password and fails if it
already exists. Provisioning any real role, credentials or environment requires
separate authorization. The bootstrap does not change existing Admin roles.
