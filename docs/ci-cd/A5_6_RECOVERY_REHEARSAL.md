# Release recovery and restoration

This procedure is for incident assessment. Production recovery, database
restoration and any new release require separate CTO approval. The rehearsal
uses synthetic data on disposable PostgreSQL 16 containers and never contacts
production. DEC-005 sets a maximum 24-hour RPO and a 4-hour RTO.

## Failure and recovery matrix

| Failure | Expected stop and evidence | Recovery decision |
| --- | --- | --- |
| Invalid image, provenance or migration evidence | No migration or deployment. Record requested digests, source SHAs and failed verification. | Obtain fresh verified evidence. Never substitute a tag or historical Admin image. |
| Host lock contention | No host mutations by the contender. | Identify the lock holder and its SSM command. Wait for a known outcome. Never remove the lock file to bypass it. |
| Migration failure or uncertain write | No subsequent API deployment. Ledger may contain an unresolved attempt. | Stop all releases. Inspect actual schema, data and every Prisma attempt. Escalate to the CTO for a reviewed forward repair or separate restoration plan. Never run reverse migrations or edit the ledger automatically. |
| Role check or database connection failure | Stop before API deployment if detected at the gate. A migration may already have completed. | Verify connectivity, role identity and grants with approved read-only evidence. Do not change grants or credentials as part of retry. |
| Server or Admin deployment fails | Earlier API changes may remain. A helper may attempt a local container restart. Inspect both actual image identities and health. | Stop on uncertain writes. Reconcile the actual pair and ledger. Only a newly attested, compatible plan may deploy an eligible image. |
| Health timeout or failed route | Both images may already be deployed. Health alone does not prove database access. | Check both local and public routes, authorization rejection, DB-backed reads, privacy, badges and enum decoding. Record which checks failed. |
| SSM interruption, timeout or unknown outcome | A missing response or command ID does not prove no write occurred. No automatic retry. | Identify the command from approved command history and logs, check its terminal state and host lock, then inspect runtime and ledger. Escalate if the outcome cannot be established. |
| Rollback fails | No reverse migration. A partial rollback can leave mixed images. | Stop and reconcile again. Do not force a previous plan or use the disabled direct rollback helper. |

## Incident procedure

1. Stop new release attempts and record the incident time, workflow run and
   SSM command ID when available. Preserve logs without credentials. If the
   send response was lost, obtain approved command history before retrying.
2. Through separately authorized read-only inspection, establish the running
   container image references, revision labels, health and complete Prisma
   attempt ledger. Compare canonical checksums and inspect unresolved attempts.
   Verify the current roles and both APIs. A successful historical run or an
   ECR tag cannot establish the current runtime.
3. For a known compatible pair, obtain a successful protected compatibility
   run and verify the exact image attestations, migration identity, current
   ledger and fresh snapshot. The planner rejects unsafe historical Admin
   revisions. Use the coordinated rollback path only when its expected current
   pair matches reality. It never runs migrations. A partial deployment needs
   new evidence and a plan for the observed pair. If the planner cannot express
   that state, escalate for a separately reviewed recovery plan.
4. Verify both services after recovery. Check server health and protected-route
   rejection, Admin health and protected-route rejection, database-backed
   access, privacy projections, badge history, notification enum decoding and
   scoped role boundaries. Record final digests and ledger checksums.
5. For suspected database corruption or data loss, stop and escalate. Obtain
   explicit approval for a separate restoration plan, restore point, isolation,
   validation and cutover. Preserve the original database. No production restore
   or cutover is authorized by this rehearsal.

## Disposable restore test

Run `python3 -B scripts/rehearse-restore.py SERVER_ROOT` from the Admin root.
Use a clean Server checkout at the reviewed A5.5 source, Docker and Git. The
script builds the migration and API images, creates an isolated network and
separate PostgreSQL 16 instances with temporary storage, applies the canonical
migrations and seeds synthetic A5.4 fixtures. It provisions synthetic roles,
takes a custom-format dump, then writes a marker after the backup. It restores
into the second instance, recreates synthetic role identities and checks all
public table data, table/column ACLs, the full migration ledger and denied
operations. It then probes both real APIs using the A5.4 privacy, badge, enum
and authorization checks. The test prints source revisions, image IDs, a data
and ACL fingerprint and elapsed times. Only resources with this run's label
are removed. Preserve any resource whose ownership cannot be verified.

For a local database-only check with an existing Server Prisma installation,
append `--database-only --local-prisma`. This uses a dynamically allocated
loopback port for the source database. It does not verify the API probes.

## Objectives and limits

Dump duration and recovery time are measured separately. The recovery clock
starts before creating the restore instance and ends after verification. The
synthetic post-backup write is deliberately absent from the restored copy.
A dump recovers only its consistent snapshot, so writes committed after that
point are outside the recovery boundary. The test does not establish a
production backup schedule, retention, off-host durability, actual data size,
restore throughput or operational response time. Verify the newest usable
backup is within 24 hours and demonstrate the complete operational recovery
within 4 hours before claiming DEC-005 compliance. Escalate any gap to the CTO.

## Local evidence

The 2027-01-02 database-only rehearsal used Server
`264f57a377f4c85c014cbe60e2b26efdcc7c0f06` and PostgreSQL 16.
It verified 14 migrations, all public table data, effective ACL entries,
role boundaries and the exclusion of a post-backup write. The dump took
0.098 seconds and restore through database verification took 2.265 seconds.
The synthetic data and ACL fingerprint was
`eb7660f946c2be47883cbb9eaec2bfbfc68d430d116b291804c025489bb59add`.
The local image build stopped at Debian repository signature verification.
The full API probes require the CI rehearsal to pass.
