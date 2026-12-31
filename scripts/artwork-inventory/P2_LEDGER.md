# P2 approved asset inventory and policy kit

The first wave contains 17 identities and 34 Day/Night masters. The candidate
registry SHA-256 is
`821c22f8c60717d998d4b0e74a61385b0c93ec03c2716ed43d4c042d9a7bbad6`.
All 17 document digests match Node's JSON.stringify. Frank must review the
mapping and provisional sizes before P3.

| Identity | Role | Intended assignment | Derivative slot and provisional size |
|---|---|---|---|
| AV-01 through AV-13 | avatar | matching curated avatar ID | avatar.profile, 96 × 96 contain |
| HERO-01 | scene | home.hero | home.hero, 360 × 180 contain |
| VISA-01 | collection_stamp | global.stamp.generic | stamp.generic, 96 × 128 contain |
| VISA-02 and VISA-03 | collection_stamp | Library only | stamp.library, 96 × 128 contain |

Assignment targets and derivative slot names are separate contracts. No
collection assignment is inferred for VISA-02 or VISA-03. The hero preserves
the 2:1 master aspect. The composition surface may crop it to its own bounds.
Stamp dimensions preserve the rectangular master aspect. Sizes remain subject
to Frank's visual review.

Server staging at `f88ba8c6d05de434cbdbc0763f390be04a3da135` accepts the
three-part global assignment target `global.stamp.generic`. Its policy
validator accepts up to two derivative slot segments. The first wave uses
two-part derivative slots. Three-part derivative slots require the pending
Server changes to validation and key encoding before use.

## Source and measurement evidence

The approved Drive folders are recorded in the mapping. All 34 downloaded
master hashes match the mapping. A local scanner run with annotations derived
from that mapping found 34 assets, no errors or duplicates. Source validation
checked the scanner records, per-variant source IDs, folder URLs, rights,
paths, byte sizes and SHA-256 hashes. The annotations reflect owner-confirmed
provenance, with no independent rights verification. Masters were unchanged.

Server's radius function measures the outer corners of every nontransparent
pixel. The 1024 px masters have a 409.6 px limit. The measurements found
**14 of 26** outside the circle. The full values and master hashes are in
[`avatar-safe-circle-evidence.json`](avatar-safe-circle-evidence.json).
The prior 15 count and rounded radii were incorrect. All 26 values were
independently checked using Sharp's decoded RGBA pixels. Ingestion fits
derivatives to the safe circle without changing the masters.

Reproduce with the approved master files named as the mapping's source IDs.

```sh
node scripts/artwork-inventory/measure-avatar-safe-circle.cjs \
  scripts/artwork-inventory/first-wave-mapping.json /path/to/masters > /tmp/avatar-evidence.json
diff -u scripts/artwork-inventory/avatar-safe-circle-evidence.json /tmp/avatar-evidence.json
```

## Preparation and review

```sh
python3 scripts/artwork-inventory/artwork_inventory.py scan /path/to/masters \
  --out /tmp/manifest.json --annotations /path/to/reviewed-annotations.json
python3 scripts/artwork-inventory/policy_prep.py \
  scripts/artwork-inventory/first-wave-mapping.json \
  --assignments scripts/artwork-inventory/first-wave-assignments.json \
  --manifest /tmp/manifest.json --source-dir /path/to/masters \
  --registry-out /tmp/registry.json --ledger-out /tmp/ledger.json
```

Compare the registry digest with the value above. Each variant's scanner
`provenance.source_id` must equal its policy `sourceId`. Its source URL
must equal the artwork's provenance URL. Supply reviewed annotations with
the corresponding role, variant, slot, rights and approval status.

The Server contract check calls the real policy registration validator with a
mock transaction and checks assignment roles against Server's resolver. Run it
against the published revision without changing the Server checkout.

```sh
node scripts/artwork-inventory/check-server-policy-contract.cjs \
  /tmp/registry.json /path/to/beer-passport-server f88ba8c6d05de434cbdbc0763f390be04a3da135
```

Registration, ingestion and publication require separate authorization.

## Other artwork

UI-01 through UI-04, screen packages, app icon and splash remain bundled.
Scenes, glassware, brewery art, per-collection stamps and passport covers
await review. Contact sheets and previews are source material only.
