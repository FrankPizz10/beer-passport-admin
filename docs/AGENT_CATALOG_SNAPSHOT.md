# Catalog agent snapshot (AG1a)

This backport starts at production source
`a6500749e32f9ea0798545d0c21328c6cbc673dd`. It adds only the catalog
snapshot route and its separate reader. It does not install artwork objects or
change Prisma models, migrations, existing Admin authorization, or writer grants.

## Contract and failure behavior

`GET /agent-api/v1/catalog-snapshot?batches=1&artwork=0` uses a Firebase ID
token in the Bearer header. Only verified UIDs listed in `AGENT_READER_UIDS`
are accepted; Admin and owner grants do not confer access. The optional
`DATABASE_URL_AGENT_READ` is a separate connection to
`beerpassport_agent_reader`. Missing configuration, an unsafe database identity,
or a database failure returns 503. Invalid tokens return 401, nonallowlisted
UIDs 403, invalid scopes 400, unknown batches 404, and oversized results 422.
Artwork requests return 400 with `artwork_unavailable` before opening a
transaction. Other methods return 405. Responses are not cacheable.

The response retains `agent-catalog-snapshot/1`, with null artwork fields.
Catalog and taxonomy include archived rows. Selected batches include touching
pairs and decision history; imported candidates and imported manifests are
global. Free text decision reasons are redacted. Raw payloads, origin evidence,
manifest event notes and reviewer identities are not returned. Source claims
remain unverified, and reviewed alias coverage is unavailable. The reader uses
one bounded repeatable-read transaction and explicit projections. Verify
`sha256` over canonical JSON of the response without that field before use;
this verifies integrity, not provenance. Do not treat partial coverage as
clearance.

## Rehearsal

The PostgreSQL 16 test applies the eleven canonical migration SQL files before
the three artwork migrations. The SQL files are immutable test fixtures copied
from the Server migration tree; their SHA-256 values are in
`server/test/fixtures/agent-snapshot/baseline/sha256.json`. They are not Admin
migrations and must never be applied to production by this repository.
Run `sh server/scripts/test-agent-catalog-postgres.sh` from the repository
root after generating the Prisma client. The script creates and removes only
its own disposable container, using temporary memory storage.

## Production approval package

No production operation is authorized by this document. Before approving a
change, confirm the running image and migration ledger again through the
approved read-only process, verify the exact source and immutable image
attestation, and review the current database privilege defaults. The protected
`Publish attested admin image` workflow only accepts current master and
requires its configured environment reviewers. Its publication writes to ECR;
request separate approval before dispatch. A PR image scan is not an attested
release image. Check auto-deploy settings before merging: a master push can
invoke the existing deploy job when `BP_AUTO_DEPLOY_ENABLED` is true.

Proposed provisioning, after separate approval:

1. Confirm the role does not exist and inspect effective PUBLIC privileges.
   Run `psql -X -v ON_ERROR_STOP=1 -f server/db/agent-reader-role.sql` using
   the approved administrative connection. The script creates a new
   `LOGIN NOINHERIT` role with no elevated attributes or memberships, sets
   default transaction read-only, grants public schema USAGE and column
   SELECT only on beers, breweries, styles, categories, discovery_batches,
   discovery_candidates, discovery_decisions, discovery_review_intents,
   discovery_candidate_pairs, discovery_import_manifests and
   discovery_manifest_events. The script is the exact grant list. It creates
   no artwork view or grants and grants no user table or write privileges.
   It fails if the role already exists. Discovery payload and import event
   note columns are necessary for hashes and validated import mappings;
   access to those columns is broader than the HTTP projection.
2. Run `psql -X -v ON_ERROR_STOP=1 -f server/db/agent-reader-audit.sql`
   using the approved administrative connection. Check effective privileges, including PUBLIC: no access to users,
   user_beers, user_badges, friends, api_keys, nonlisted columns or artwork,
   and no write or role membership privileges. Abort if any check fails.
   Verify a read-only transaction as the dedicated login and a denied write
   in a transaction that is rolled back. Provisioning a password and setting
   the host secret are separate credential changes requiring approval; no
   password is present in the SQL. Configure only the dedicated reader URL
   and approved UID allowlist via the existing secret/configuration process.
3. Separately approve deployment of the attested digest through the existing
   protected release procedure. Verify Admin health and normal read paths.
   Do not fetch the production snapshot until both endpoint and reader are
   ready and the single retrieval is separately authorized for execution.

Recovery: stop the rollout on any failed gate. Disable the agent allowlist
and reader configuration using the approved configuration procedure; restore
the previously verified Admin image digest through the protected rollback
procedure and verify health. No migration is part of this release. If the new
role was created, retain it disabled pending a separately approved cleanup:
revoke login and terminate its sessions only with explicit approval, then
review and revoke the listed grants before any approved role removal. An image
rollback does not undo database grants or credential changes.

Rollback artifact: ECR read-only lookup with `beerpassport-agent` confirmed
`sha256:2e3a124930d137f49a4b403d86e4c81538962bdbfae91addc269afce1156644c`
for `coordinated-a6500749e32f9ea0798545d0c21328c6cbc673dd`. Reconfirm the
running digest and rollback target immediately before an approved release.

## Proposed release commands

These are review instructions only. Use the existing protected publisher on
the exact reviewed master SHA after approval; it requires its environment
review and publishes an attestation. Record the returned digest and verify
its source SHA. Do not enable the legacy automatic deployment as part of this
change. Obtain separate approval for the constrained deployment and for any
host secret configuration. Use the designated managed node from the existing
release configuration. The existing version 2 SSM document accepts only a
digest. After verifying the administrative identity for the approved operation,
the operator can submit:

```sh
aws sts get-caller-identity --profile beerpassport-admin
aws ssm send-command --profile beerpassport-admin --region us-east-1   --instance-ids "$MANAGED_NODE" --document-name BeerPassportDeployAdmin   --document-version 2 --parameters "Digest=$CANDIDATE_DIGEST"
aws ssm get-command-invocation --profile beerpassport-admin --region us-east-1   --command-id "$COMMAND_ID" --instance-id "$MANAGED_NODE" --query Status
```

Record the command ID from the submission. Wait for Success and check Admin
health and the existing Admin routes. If the outcome is unknown, inspect the
same command before any retry. For an approved rollback, disable the agent
configuration through its separately approved process and submit the same
version 2 document with the verified prior digest:

```sh
aws ssm send-command --profile beerpassport-admin --region us-east-1   --instance-ids "$MANAGED_NODE" --document-name BeerPassportDeployAdmin   --document-version 2 --parameters "Digest=$ROLLBACK_DIGEST"
```

Check the new command status and health. With separate database approval,
disable the new login using `ALTER ROLE beerpassport_agent_reader NOLOGIN`.
Existing sessions are not terminated by NOLOGIN: inspect and terminate only
the dedicated reader sessions under the same approved recovery plan. Revoke
the exact column and schema grants listed in `agent-reader-role.sql` after
review; retain the role until cleanup is separately approved. Do not use
DROP OWNED or change shared roles. No production SQL,
credential, IAM or deployment action is performed by this backport.
