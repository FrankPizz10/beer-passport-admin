# A5.5 coordinated releases

The Admin repository is the sole release coordinator. Server owns the migration
chain; Admin never runs a second chain. The host coordinator holds
`production-release.lock` across inspection, migration, role verification, both
deployments and checks. Mutation helpers require its inherited lock. GitHub
concurrency alone is scoped to one repository and cannot protect a host.

## Modes

| Mode | Schema | API changes |
| --- | --- | --- |
| server | Already at the tested schema | Server only |
| admin | Already at the tested schema | Admin only |
| database | Apply the pending canonical chain once | Explicitly select Server and/or Admin |
| full | Apply pending migrations if any | Server then Admin; require frontend review |

Every mode verifies both APIs, role permissions and the live ledger. A selective
forward release requires equal migration chains. The tested baseline and candidate
pair must describe the actual running images; after a partial release, produce
new evidence for the observed pair before another forward release. The planner
checks all four combinations on the candidate schema, including the combinations
encountered during a partial deployment.

## Preparation and review

1. Establish running image digests, source SHAs and the complete migration ledger
   through an approved read only inspection. A5.1 did not establish these facts.
   Never infer them from a successful publish or an old workflow receipt.
2. Publish reviewed images through the existing protected publishers. The Server
   application and migration source must be the current `release/2.0` head;
   Admin must be the current `master` head. The staging PRs do not promote those
   branches. The CTO owns promotion. Admin images must contain the revision
   label added by this change. Existing images without it cannot be used.
3. Run **Produce release compatibility evidence** on protected Admin master with
   the candidate Server SHA and verified baseline Server and Admin SHAs.
   The workflow checks ancestry, rejects Admin baselines before A5.4, builds
   sources in disposable Docker/PostgreSQL 16 and tests the four combinations,
   privacy, enum decoding, role boundaries, migration replay and drift. The
   successful run uploads a source and checksum manifest for 30 days. This
   tests source builds; image provenance separately binds published digests to
   those sources. It does not prove production runtime identity.
4. Review the run, image attestations, migration checksums, fresh snapshot and
   frontend compatibility. Netlify publication is independent. For a full
   release, provide a link to reviewed evidence of backward compatibility or
   a confirmed publication hold. Do not expose a dependent UI until its API
   contract is available. Existing installed mobile clients also need backward
   compatible responses.
5. The protected **Coordinated production release** workflow accepts the
   successful evidence run ID, snapshot name and a JSON request such as:

   ```json
   {
     "mode": "full",
     "direction": "forward",
     "frontend": "publication-held",
     "frontendEvidence": "https://github.com/OWNER/REPO/actions/runs/REVIEW_RUN",
     "migration": "sha256:<64 hex>",
     "images": {
       "baseline": {"server": "sha256:<64 hex>", "admin": "sha256:<64 hex>"},
       "candidate": {"server": "sha256:<64 hex>", "admin": "sha256:<64 hex>"}
     }
   }
   ```

   For database mode add boolean `server` and `admin` selections. For other
   modes use `server`, `admin` or `full` as the mode. Replace placeholders
   with attested digests. The reviewer must verify the frontend link and hold
   or compatibility claim; the workflow does not query or change Netlify.
   The workflow verifies the evidence run, source heads, image provenance,
   registry entries and snapshot. The host independently checks live images,
   source labels, migration files and ledger before mutations.

## Migration ledger

The host reads every Prisma attempt without changing the ledger. Each canonical
migration must have exactly one successful completion with the canonical SQL
checksum. Unknown names, missing completions, duplicate completions and
unresolved attempts stop the release. A rolled back attempt is accepted only
when the same migration subsequently completed successfully. Its checksum
may reflect the earlier failed SQL and must be a valid SHA-256 value.

The Admin schema is pinned to Server merge `f5699ddc2484cc06c565680b670bc769eb454c6e`.
Both schema files have SHA-256
`d42d6f788ba06cd58388074d8a2e0f05acd154ddb696215b0dfc3db5f635144a`.
Evidence generation verifies the pinned revision and exact schema bytes.
Each API still generates its own Prisma client.

## Rollback and failures

Use `direction: rollback` with the same tested evidence and digests, selecting
server, admin or full. The host must currently match the candidate pair and
candidate ledger. The selected baseline images must have passed the candidate
schema rehearsal. The unsafe historical Admin revisions are rejected; the
baseline must descend from the A5.4 safe Admin merge. Rollback never runs
migrations and cannot reverse data changes. A partial deployment or an
unexpected runtime requires fresh evidence; do not force the old plan.

A failed migration, role check, timeout or health check stops the sequence.
The individual deployment helpers may restore their previous container on
startup failure; the coordinator does not automatically reverse a successful
migration or another API deployment. Inspect the SSM command, actual images,
ledger and health before any retry. Stop on uncertain writes. Recovery or
restoration requires a separately approved plan; A5.6 covers that rehearsal.

## Activation boundary

This PR supplies code and the proposed
`ssm-coordinated-release-document.json`; it does not install or authorize it.
Before production use, the CTO must separately approve and verify installation
of the coordinator, lock helper and updated host mutation helpers, the
constrained SSM document and its narrowly scoped permissions. Ensure all old
SSM paths and independent deploy/migration workflows are disabled or blocked
before enabling the new workflow. Install and verify the pinned helper and SQL
checksums under root ownership. Preserve the existing OIDC roles, host secrets,
snapshot gate and environment reviewers. No IAM, secret, host or production
changes are made by this work. Until activation and runtime reconciliation,
production readiness is unverified.

For incident assessment, failure boundaries and the disposable restoration
procedure, see [A5.6 recovery rehearsal](A5_6_RECOVERY_REHEARSAL.md).
