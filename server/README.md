# BeerPassport Admin Server

Admin API for the BeerPassport catalog viewer and review workflows. It serves
catalog, user, and admin metadata from PostgreSQL through Prisma, verifies
Firebase identity and database-backed admin access, and keeps catalog writes on
narrow, separately credentialed paths.

## Read only rules

- All routes are mounted under /admin-api/v1. Every route except
  GET /admin-api/v1/health is behind decodeAdminToken.
- Read paths use DATABASE_URL, a SELECT-only role where possible.
- Mutations are allowlisted by module and use separate least-privilege writers:
  image approval, discovery review/manifests, catalog changes, and owner-only
  collection administration.
- The read-only guard test (src/readOnlyGuard.test.ts) scans server source and
  allows mutation calls only in explicitly listed writer/transaction modules.
  Collection creation/editing/member changes/retirement are implemented in
  collectionAdmin.ts and routes/collectionAdmin.ts; no other server route may
  mutate those tables.
- Projections live in one file, src/projections.ts. Forbidden in every
  projection: the users notification token, the api_keys key column, and
  the beers search vector.
- Use a SELECT only Postgres role in DATABASE_URL where possible, as
  defense in depth.

## Environment variables

See .env.example. Summary:

- DATABASE_URL: PostgreSQL connection string. Local value:
  postgresql://postgres@127.0.0.1:54329/beerpassport_dev (the local psql
  helper connects as user postgres with no password).
- PORT: listen port, default 4100.
- ADMIN_ORIGIN: the single CORS origin allowed, default
  http://localhost:3000.
- FIREBASE_* service account variables: used to build the firebase-admin
  cert exactly as the pilot server does. Server only, never committed.
- FIREBASE_AUTH_EMULATOR_HOST: when set, firebase-admin initializes with
  only a project id (FIREBASE_PROJECT_ID, default beerpassport-local) and
  no credential.
- When Firebase is not configured the server still boots. Token
  verification raises a distinct not configured error, and
  GET /admin/accounts returns an empty list with firebase_configured false
  so the UI degrades gracefully.

## How to run

    npm install
    npm run prisma:generate
    npm run build
    npm start

For development: npm run dev. For tests: npm test. Database integration
tests are opt in: RUN_DB_TESTS=1 npm test with DATABASE_URL set.

## Prisma schema and connections

The Admin client is generated independently from the Server schema at
`241556375c271459465147bd593c02ef38792460` on staging. Its SHA-256 is
`3a733a1031842a75ac026bf9a533e208e87b3fc2f3084540148c45cf3fc831cd`.
`npm run prisma:generate` verifies the checked-in bytes before generation.
Run `bash scripts/check-schema-drift.sh` from `server/` for the offline
check, or add `--source` to verify the immutable public Server source.
Update the pin and digest together after review.

This staging schema includes artwork and curated-avatar models absent from
the A5.1 release audit's Server revision. The corresponding Server migrations
must be applied and compatibility tested before deploying this client. Server
remains the sole migration authority. This pin does not authorize promotion.

The viewer uses at most three connections per process. Each of the five
scoped writers and the agent reader uses at most one, for an Admin maximum of
nine. Each optional client uses its own URL and remains disabled when unset.
These limits exclude Server and migration connections. Recheck the combined
budget against the actual PostgreSQL and host limits before release.

## How auth works

Every /admin-api/v1 route except health sits behind decodeAdminToken. It
verifies the Firebase Bearer token, then resolves owner/admin access from the
admin grant store and confirms a matching users row. On success it sets
res.locals.firebaseUid, res.locals.adminRole, and res.locals.user. Collection
mutations additionally require the configured owner UID; admin-role users
remain read-only for collections.

## Routes and mutations (base /admin-api/v1)

- GET /health (public): { ok: true }
- GET /catalog/beers, GET /catalog/beers/:id
- GET /catalog/breweries, GET /catalog/breweries/:id
- GET /catalog/categories, GET /catalog/categories/:id
- GET /catalog/styles, GET /catalog/styles/:id
- GET /catalog/collections, GET /catalog/collections/:id,
  GET /catalog/collections/:id/history
- GET /catalog/collection-beers
- Owner-only POST /catalog/collections and PUT /catalog/collections/:id
- Owner-only POST /catalog/collections/:id/members,
  DELETE /catalog/collections/:id/members/:beerId, and
  POST /catalog/collections/:id/retire (retire is a soft removal; no physical
  collection or earned-badge deletion occurs)
- GET /catalog/beverage-images
- GET /users, GET /users/:id
- GET /users/:id/beers, GET /users/:id/badges, GET /users/:id/friends,
  GET /users/:id/notifications
- GET /admin/overview, GET /admin/target, GET /admin/api-keys,
  GET /admin/accounts

Lists return { results, pagination: { page, page_size, total_results,
total_pages } }. Sorting uses ?sort=<field>&direction=<asc|desc> with a
per resource allowlist (see src/pagination.ts).

## Database runtime role (read only at the database layer)

The viewer must not run on migration or application-owner credentials.
`db/readonly-role.sql` creates the dedicated `beerpassport_admin_viewer`
role: LOGIN, NOINHERIT, NOREPLICATION, NOBYPASSRLS, SELECT-only on an
explicit table list, with
column-level exclusions for `users.notification_token` and `api_keys.key`,
no default privileges (future tables are never auto-granted), and a
connection limit of 20 (Prisma pools; the overview endpoint fans out).
The script runs as a single transaction: any failure rolls back every
change it made (attributes, password, membership revocations, grants).
Run it as a plain `psql -f` script; do not wrap it in an outer
transaction. Run it once as a PostgreSQL superuser: the one-time
bootstrap creates and alters the role, revokes its memberships, and
audits cluster-wide privileges, which requires a superuser. The viewer
role itself remains fully restricted at runtime.
Point `DATABASE_URL` at this role outside local development.
`db/verify-readonly-role.sql` is the self-checking verification: run it
connected as the role; every check prints PASS and any unexpected success
fails the script. Both were executed against the local development
database on 2026-11-21 (all checks PASS, and the live integration suite
passes 4/4 running as this role). Production execution requires CTO
approval; see `docs/DEPLOYMENT_RUNBOOK.md`.

## Collection administration writes

Collection management uses a dedicated runtime connection rather than the
read-only viewer or migration owner. Configure
`DATABASE_URL_COLLECTION_ADMIN_WRITE` with the
`beerpassport_collection_admin_writer` role from
`db/collection-admin-writer-role.sql`. That role can select collection,
member, beer, and history rows; insert/update collection fields; insert/delete
memberships; and insert history events. It cannot physically delete
collections or update/delete history or earned badges. Run
`db/verify-collection-admin-writer.sql` while connected as that role.

The admin API owns collection administration business rules and writes; the
mobile backend remains authoritative for consumer collection reads and user
progress. Backend PR #55 in beer-passport-server is a required prerequisite:
it owns the canonical retirement/history schema migration and consumer
read/progress behavior.

Production rollout order:
1. Merge backend PR #55, then apply its canonical migration exactly once.
2. Apply the updated `db/readonly-role.sql` (or its explicit history-table
   SELECT grant if the viewer role is already provisioned).
3. Provision the dedicated writer role with
   `db/collection-admin-writer-role.sql`, run its verification script, and
   set `DATABASE_URL_COLLECTION_ADMIN_WRITE` through the deployment's existing
   secrets process.

The copy under `db/migrations/008-collection-administration.sql` is for
local/disposable admin databases only; never apply it in production or apply
both copies to one database.
Leaving the writer URL unset disables collection mutations and hides owner
controls in the UI.

Collection member removal records before/after history and does not modify
user_badges. Retirement keeps the collection and member rows, records the
full member snapshot, and leaves earned badges intact. The mobile backend is
responsible for excluding retired collections from public lists and new
progress while continuing to count previously earned badges.

## Schema drift check

Server owns the canonical schema and migrations. Admin generates independently
from the byte-identical pinned copy. Update `scripts/prisma-schema-pin.cjs`
and the vendored schema together after reviewing the Server revision.
Generation verifies the digest offline. CI also compares the immutable public
Server source and tests deliberate drift.

    node scripts/verify-prisma-source.cjs
    node --test scripts/test-prisma-schema-pin.cjs
    bash scripts/check-schema-drift.sh

Server migration SQL owns checks and partial indexes that Prisma cannot
express. The Admin SQL mirrors are fixture-only and must never be deployed.

### Artwork storage integration boundary

Artwork references are opaque object keys, not delivery URLs or bucket names.
Future admin previews and uploads need an authorized server endpoint that signs
short lived URLs for the selected object and operation. The browser must be
able to reach the signed endpoint directly; local signing must use a host and
port reachable from the browser, not a Compose-only hostname. Configure the
storage endpoint's CORS for the actual admin origin, allowed GET/PUT methods and
the signed upload headers (including content type and checksum as applicable).
Expose response headers only as needed. Keep local credentials on the server and
use AWS S3 in production. RustFS is the local candidate; compatibility and CORS
require verification when storage integration is implemented.

## Seed

    npm run seed

scripts/seed-local.ts inserts synthetic local data (example.com users, a
Local Test Collection, placeholder API keys, placeholder beverage images)
so empty tables can be exercised. It hard refuses to run unless the
DATABASE_URL hostname is localhost or 127.0.0.1, and it is idempotent: it
deletes the rows it owns before inserting fresh ones. Never run it against
a remote database.
