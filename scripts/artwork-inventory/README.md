# Artwork inventory (Batch 1)

Local-only inventory scanner and manifest contract for the owned digital
artwork vault. Implements Batch 1 of the hub plan
(`beer-passport-project: product/redesign/Digital_Artwork_Implementation_Batches.md`).

## Why this lives in beer-passport-admin

Frank's long-term workflow is to manage and preview owned artwork through
admin. The manifest this tool produces is the input contract for that
future workflow: Batch 4 ingest will read a reviewed manifest plus
annotations to create asset identities and versions, and Batch 5 previews
will render from the same role and slot contract. Keeping the scanner and
its schema beside the consumer means the contract evolves in one place,
and this repository already carries Python operational scripts with tests
in CI. The hub stays the planning and decision record.

The scanner is not the admin integration. It is a standalone local tool:
no network, no Drive access, no database, no production contact. It
inventories a human-exported local directory and writes a deterministic
manifest and findings report to destinations outside the scanned root.

## Prerequisites

Python 3.12, standard library only, matching the other scripts in this
repository. Image metadata is read by parsing file structure, which avoids
adding an imaging dependency for this batch.

## What validation means

Each supported file (PNG, JPEG, GIF, WebP, BMP, detected by magic bytes)
has its container structure verified end to end: chunk, marker, and block
walks, length fields, PNG CRCs, required end markers (IEND, EOI, GIF
trailer), RIFF and BMP size fields, and no trailing data. Truncated and
malformed files are reported as errors with the specific failure.

Pixels are never decoded. A structurally valid file can still contain
undecodable pixel data, alpha is a header-presence fact, and
`transparent_pixels` is reported as `null` (not measured) rather than
guessed. JPEG EXIF orientation is not applied to dimensions.

## Run it

From the repository root:

```bash
python3 scripts/artwork-inventory/artwork_inventory.py scan \
  /path/to/exported-artwork \
  --out /path/to/manifest.json \
  --report /path/to/report.json \
  --annotations /path/to/annotations.json
```

`--report` and `--annotations` are optional. Run the tests:

```bash
python3 -m unittest discover -s scripts/artwork-inventory/tests
```

## Output safety

All destinations are validated before anything is read or written:

- A destination inside the scanned artwork root is rejected, including
  through a symlinked directory, so the tool can never overwrite artwork
  or scan its own output.
- The manifest and report destinations must not be the same file, and
  neither may overwrite the annotations input. Aliases are detected by
  resolved path and by file identity, so existing hard links are caught
  as well as symlinks.
- A destination that is a hard link to a file inside the root is
  rejected, since writing it would overwrite artwork from outside.
- An existing directory as a destination, or a missing destination
  directory, is rejected.
- An existing regular file outside the root that aliases nothing
  protected may be overwritten; that is normal rerun behavior.

Publication is staged: every output is first written to a temp file in
its destination directory, so a staging failure (unwritable directory,
full disk) touches no destination. Staged files are then renamed into
place; if a rename fails partway, already-published destinations are
rolled back to their previous contents, or removed if they did not
exist. The residual risk is a process crash between the two renames,
which no multi-file scheme can make atomic; that leaves at most one
output newer than the other, never a truncated file. Temp files are
cleaned up on every path.

## Exit behavior

- `0`: scan completed. Corrupt, truncated, unsupported, or unreadable
  files do not fail the scan; they appear in the manifest `errors` array
  and the report with the specific reason. A scan with errors is a
  partial result; review every error before trusting coverage.
- `2`: invalid input (bad root, unsafe destination, invalid annotations).
  The message names every problem found; nothing is written and there is
  no traceback.

## Manifest and annotations

Schemas: `schema/manifest.schema.json`, `schema/annotations.schema.json`.
Synthetic examples: `examples/`. Do not commit a real vault inventory or
artwork; generated outputs stay local (see `.gitignore`).

Measured per asset: full-SHA-256 `asset_id` (no truncated prefixes, so
identity collisions and prefix misattachment are not possible),
`relative_path`, `file_name`, `byte_size`, `format`, `width`, `height`,
`alpha_channel`, `transparent_pixels`, `sha256`. Output is deterministic:
sorted paths and keys, no timestamps.

Reviewer fields default to neutral unknowns and are set only through the
annotations file: `candidate_role`, `variant_theme`, `kind` (sheet,
individual, unknown), `proposed_slot`, `group_id`, `provenance`,
`rights_status`, `status`, `notes`. The scanner never infers ownership,
approval, role, or mappings from a filename. The annotations file is
validated completely against the contract (structure, key format, field
types, enum values, provenance shape) before the scan; any violation is a
clear exit-2 error listing every problem.

Annotation keys are the full `asset_id` or bare full SHA-256:

- **Rename:** hash unchanged, annotations still apply.
- **Changed bytes:** hash changes, the old annotation matches nothing and
  is reported under `orphaned_annotations`, never applied to different
  content.
- **Duplicate content:** two paths, one identity, both entries kept and
  reported under `duplicate_groups`, never merged. An annotation applies
  to every copy, which is itself a signal to resolve the duplication.

## Reading the report

`summary` counts; `errors` with reasons; `duplicate_groups`;
`likely_sheets_suggestions` (heuristics only, `kind` stays `unknown`
until a reviewer sets it; source sheets are not production-ready
individuals); `incomplete_metadata`; `unpaired_day_night_groups` (only
reviewer-declared `group_id` groups are checked; nothing is paired by
filename); `orphaned_annotations`.

## CI

Changes under `scripts/` classify as backend in
`scripts/classify-ci-changes.cjs`, so the server CI job runs. That job
enumerates its Python checks explicitly, and workflow files cannot be
pushed by the agent GitHub App (see the delivery note at the top of
`.github/workflows/ci.yml`). Following that ownership rule, the exact CI
addition ships as a docs copy for Frank or Codex to apply:
`docs/ci-cd/artwork-inventory-ci.md`. Until it is applied, CI does not run
these tests; the PR that introduced this tool ran them locally and
reported the results.

## How this feeds the admin workflow later

1. A human exports the vault locally and runs the scanner.
2. Reviewers annotate roles, variants, groups, provenance, and rights in
   the annotations file; the report drives cleanup (duplicates, sheets,
   unpaired variants, incomplete metadata).
3. Batch 4 ingest consumes the reviewed manifest as its input contract:
   asset identity from full SHA-256, role and slot proposals as draft
   assignments, provenance and rights carried into the asset record.
   Nothing publishes from the manifest alone.
4. Batch 5 previews render from the same role and slot contract, so what
   reviewers annotated is what they preview.

Provisional slot names for annotations until Batch 2 reviews the contract:
`beer_detail.scene`, `beer_detail.foreground`, `discover_card.scene`,
`discover_card.foreground`, `collection_card.scene`,
`collection_detail.scene`, `collection.stamp`, `passport.stamp`,
`passport.cover`, `home.hero`, `screen.empty_state`, `app.icon`,
`app.splash`. Aspect ratios, crop, anchors, and safe areas stay
provisional until the relevant Figma frames are reviewed.

## Limitations

- SVG and other non-raster files are reported unsupported.
- GIF alpha detection scans for a Graphic Control Extension
  transparent-color flag; a coincidental byte pattern in image data could
  report alpha presence where none is used. It never asserts transparent
  pixels.
- Destination validation resolves symlinks at validation time; it does
  not defend against a path being swapped between validation and write.
- Nothing here publishes art, assigns catalog objects, or changes the
  TD-7 policy question, which remains Frank's decision in the hub plan.
