# Historical SQL fixtures

These files are non-deployable historical mirrors for isolated disposable
Admin tests. Preserve their bytes for reproducibility. Server owns the
ordered Prisma migrations and their applied checksums. Never apply these
mirrors to shared or production databases. Role bootstrap and verification
scripts in the parent directory are separate operations requiring review.

## Server equivalents at the pinned revision

| Admin fixture | Server migration | Disposable tests |
| --- | --- | --- |
| 001 image approval | 20261123000001_discovery_hub_mirror | approval-role and discovery suites |
| 002 discovery staging | 20261123000001_discovery_hub_mirror | discovery suites |
| 003 decisions | 20261123000001_discovery_hub_mirror and 20261124000001_discovery_sql_safeguards | discovery suites |
| 004 image review | 20261123000001_discovery_hub_mirror | discovery suites |
| 005 manifests | 20261123000001_discovery_hub_mirror | discovery suites |
| 006 admin access | 20261125000001_admin_access | admin-access |
| 007 catalog changes | 20261125000002_catalog_changes | catalog-changes |
| 008 collection history | 20261202000002_collection_admin_history | no direct shell reference |

The discovery mirror has matching tables and column types with differences
in constraint naming, explicit referential actions and additional Server
image decision fields. The safeguards migration owns the discovery decision
target CHECK. Admin 006 includes a transaction wrapper and guarded viewer
grant. Admin 007 includes archive columns, checks, indexes and a guarded
viewer grant. Admin 008 adds a viewer SELECT grant that the Server history
migration does not provide. Review and provision scoped roles separately.

Server also owns the initial schema and friend ordering CHECK, discovery
search and pg_trgm, review intents, badge earned-at backfill, follow requests,
smoke, artwork foundation, curated avatars and artwork review migrations.
These include SQL-only checks and triggers that client generation cannot
reproduce. Use the Server migration ledger and preserve its checksums.

Disposable discovery tests use 001–005, the approval-role test uses 001,
admin-access uses 006 and catalog-changes uses 007. No direct shell test
reference to 008 was found. These fixtures do not establish migration parity.

## Canonical chain inventory

The following inventory is against Server revision
`241556375c271459465147bd593c02ef38792460`. The Admin numbers above refer
to fixtures, never to a second execution order.

| Server migration | Admin equivalent and SQL-only behavior |
| --- | --- |
| 20261027000001_init | No mirror. Baseline tables and the canonical friend-order CHECK. |
| 20261121000001_discovery_search | No mirror. `pg_trgm`, search-vector backfill and GIN indexes. |
| 20261123000001_discovery_hub_mirror | 001–005. Consolidated table/column creation, named foreign keys and unique indexes. Admin 004 adds image decision fields and a fetch reference. Admin grants are separate from this generated DDL. |
| 20261124000001_discovery_sql_safeguards | 003 target-present CHECK and guarded viewer grants for the discovery tables. |
| 20261124000002_discovery_review_intents | No mirror. Review-intent foreign keys and guarded viewer/reviewer grants, including sequence usage. |
| 20261125000001_admin_access | 006. Same access tables and action CHECK. Admin wraps the SQL in a transaction and issues the viewer grants separately. |
| 20261125000002_catalog_changes | 007. Archive columns, request/event checks and indexes, and guarded viewer SELECT. |
| 20261201000001_badge_earned_at | No mirror. Backfills earned timestamps from existing rows. |
| 20261202000001_follow_requests | No mirror. Adds the notification enum value, unique request pair and cascading foreign keys. |
| 20261202000002_collection_admin_history | 008. Same history table, retirement column and index. Only the Admin fixture grants viewer SELECT; provision the role separately. |
| 20261203000001_release_pipeline_smoke | No mirror. SQL no-op recorded in the migration ledger. |
| 20261211000001_artwork_foundation | No mirror. Artwork checks, target constraints and indexes. |
| 20261212000001_curated_avatars | No mirror. Approved avatar seed, target constraints and selection trigger. |
| 20261229000001_artwork_review | No mirror. Reviewed policies, immutable records and lifecycle triggers. |

The role scripts in the parent directory provision viewer, image approver,
discovery reviewer, catalog writer, collection writer, access writer and
agent reader privileges. The agent artwork view is a separate projection.
Guarded migration grants apply only if the corresponding role already exists.
Role provisioning and verification remain separate from migration execution.
