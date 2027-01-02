# Catalog batch preparation

This flow prepares new beer entities for one owner approval per manifest. It leaves
artwork, existing beer links and ambiguous identities outside the import path.

## Inputs and offline planning

Use the existing authorized AG1a catalog snapshot. Verify its digest and retain
it privately with the research, policy and resulting plan. The planner checks the
snapshot digest, scoped source mapping coverage, prior decisions, pending pairs,
existing producer and taxonomy, catalog and scoped staging rivals, and valid
GTIN collisions. Its staging search covers the snapshot scope only. It cannot
prove global uniqueness or independently verify the contents of a web page.

A research agent supplies claims backed by current producer pages. Check that
the source identifies the exact product, producer and variant. Record an unknown
ABV as null. Do not infer origin or taxonomy from a product name alone. The
policy lists approved exact hostnames for each existing producer. Product aliases
may be added with a source URL after review. Treat these inputs as trusted
review material and retain the evidence privately.

Research input fields are `snapshot_sha256` and `claims`. Each claim has
`candidate_id`, `payload_sha256`, `producer_id`, `name`, `style_id`,
`abv` and `source_url`. Policy fields are `version`, `producers` (each
with `producer_id` and `hosts`), and optional `product_aliases` (each with
`producer_id`, `name`, `aliases` and `source_url`).

From the Admin server directory, run the offline planner with private input paths.

```sh
npx ts-node scripts/plan-catalog-batch.ts --snapshot /private/path/snapshot.json \
  --research /private/path/research.json --policy /private/path/policy.json \
  --limit 100 > /private/path/plan.json
```

Use `--after-id` with the previous plan's `scope.next_after_id` for the
next page, or `--ids 1,2` for an explicit selection. A plan with more than one
batch must be regenerated for a single batch before preparation. Held records
are never selected. Review counts, evidence, and rival IDs before submitting.

## Preparation and approval

The authenticated Admin API requires the caller's user ID in
`CATALOG_BATCH_PREPARER_USER_IDS`. Unset means nobody can prepare. This is a
separate permission from the existing
`DISCOVERY_MANIFEST_APPROVER_USER_IDS` owner gate. Configure either only through
the normal separately approved deployment process. The preparer is trusted to
supply researched evidence. A plan hash detects changes and binds audit records;
it is not a signature or proof that a source claim is true.

1. POST the complete plan as `{ "plan": ... }` to
   `/admin-api/v1/discovery/batches/:id/prepare-catalog`. The API rechecks
   live candidates, taxonomy and scoped rivals and atomically records selection
   intents for up to 100 ready records. Repeated or stale plans are refused.
2. POST to `/admin-api/v1/discovery/batches/:id/manifests` with
   `entity_only: true`, `batch_plan_sha256` and the returned
   `selected_ids` as `candidate_ids`. This creates a draft v3 manifest
   without fetching or importing historical photos.
3. The owner reviews the manifest and evidence summary and approves its exact
   SHA-256 through the existing manifest approval endpoint. Approval alone does
   not import anything.
4. An authorized operator separately runs the existing manifest executor with
   the approved ID and hash. It rechecks state, catalog collisions and taxonomy
   before writing. Use its dry-run option first. No production deployment,
   provisioning or import is implied by running the planner.

Keep the plan and research with the approval record. Resolve held cases through
new evidence or the existing individual review path. Source links and hashes
are not stored as artwork. The read-only agent CLI cannot submit writes.
