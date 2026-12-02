### Admin fixes: catalog list 500s, invisible primary buttons on the candidate and beer pages

Branch `fix/admin-catalog-and-review-controls` from master 633753b. Three live defects, each reproduced before fixing and verified after. No schema changes, no migrations, no decision-semantics or API-contract changes. (This file previously held notes for the long-merged `discovery/production-readiness-fixes` branch; replaced for this branch per the task brief.)

#### Issue 1: /admin/catalog/breweries, /admin/catalog/categories, /admin/catalog/styles returned 500

**Reproduced failure (before):** disposable socket-only Postgres 16 (db-recovery binaries, uid 65534), schema generated from the current `server/prisma/schema.prisma`, viewer role from `server/db/readonly-role.sql`, seeded brewery/category/style/beer rows, real Express app + real Prisma client connected as `beerpassport_admin_viewer`. Harness kept outside the repo at `~/workspace/admin-image-workflow/repro-adminfix/` (runner `run-repro.sh`, output `repro-output.txt`). Result before the fix:

- `GET /catalog/beers` 200, `GET /catalog/collections` 200
- `GET /catalog/breweries`, `/categories`, `/styles` all **500** `{"error":{"code":"internal_error"}}`, server log: `PrismaClientValidationError` at `server/src/routes/catalog.ts:121` — `Invalid value { where: { archived_at: null } } of type Json for field beers on model BreweriesCountOutputType. Expected either true or false.`

**Root cause:** `server/src/projections.ts` — `breweryListSelect` (line 51), `categoryListSelect` (line 74), and `styleListSelect` (line 89) used filtered relation counts: `_count: { select: { beers: { where: { archived_at: null } } } }`. The pinned Prisma **4.14.0** client (`server/package.json`) does not support a `where` inside a `_count` select and rejects the query at client-side validation, before any SQL runs. The beers list (no `_count`) and collections list (unfiltered `_count: { collection_beers: true }`) were unaffected, which is why only these three pages failed. Not a grant problem (the viewer holds table-level SELECT on all three tables) and not a schema gap (all three tables have `archived_at`, added by migration 007 alongside beers).

**Fix:** removed the `_count` blocks from the three list projections (with a comment naming the Prisma 4.14 limitation), and the three list handlers in `server/src/routes/catalog.ts` now compute the same non-archived counts with one `groupBy` per relation over the current page's ids (`beers` by `brewery_id` / `cat_id` / `style_id`, plus `styles` by `cat_id` for categories), attaching `beer_count` / `style_count` and an `_count` object in exactly the previous response shape. Semantics unchanged: archived rows are still excluded from the counts, matching the detail endpoints.

**Verified after:** same disposable-DB harness, now also seeded with an archived beer and an archived style: all five list endpoints 200; brewery `beer_count: 1`, category `beer_count: 1, style_count: 1`, style `beer_count: 1` (archived rows excluded).

**Regression test:** new `server/src/routes/catalog.test.ts` (4 tests). The stub Prisma reproduces the 4.14 client validation (throws if a `_count` select entry carries a `where`), so the suite fails on the old code (verified by stashing the fix: 3 endpoint tests fail) and passes on the fix, asserting 200s, counts, and pagination shape for all three endpoints.

#### Issues 2 and 3: primary buttons invisible on /admin/discovery/candidates/33 and /admin/catalog/beers/1 — one shared root cause

**Reproduced failure (before):** the real pages rendered in Playwright Chromium via a fixture harness (real components + real CSS, mocked fetch; harness at `~/workspace/admin-image-workflow/repro-adminfix/qa-harness-adminfix.tsx`). On the candidate page, the step-4 "Select candidate" button rendered as an **unlabeled blank white box** (visible in `candidate33-desktop-before.png`); same for "Save changes" on the beer page. Measured computed styles before the fix: `background: rgb(255,255,255)`, `color: rgb(255,255,255)` — white text on a white button. The buttons were present, enabled, and clickable; their labels were invisible, which is why the controls read as "not visible/usable."

**Root cause:** a CSS specificity loss in `src/viewer.css`. The legacy per-container rule at line 54, `.decision-actions button { ... background: #fff; ... }` (specificity 0,1,1), beats the design-system rule `.btn-primary { background: var(--bp-accent); color: #fff; }` (0,1,0) for `background`, while the white `color` has no competitor and still applies. Both reported buttons are `btn btn-primary` inside a `.decision-actions` container (candidate step 4 in `DiscoveryCandidateDetailPage.tsx`, the catalog editor in `CatalogEditor.tsx`). The same trap was latent for any primary button inside `.decision-actions`, `.queue-actions`, `.pagination`, `.admin-header`, or `.state-box` containers (all have 0,1,1 white-background button rules).

**Fix:** one place, `src/viewer.css`: the primary declaration is now `.btn.btn-primary` / `.btn.btn-primary:hover` (0,2,0), with a comment explaining the trap. Every `btn-primary` usage in the app also carries `btn` (verified by grep across all pages/components), so nothing loses the style, and the accent fill now wins in every container. No component, endpoint, or semantics changes.

**Verified after:** computed styles for both buttons: `background: rgb(154, 98, 6)` (`--bp-accent` #9a6206), `color: rgb(255,255,255)`. Playwright measurements at desktop 1440, 440px, and 390px (`after-measurements.json` in the repro folder): Select/Hold/Reject found, visible, enabled; Unhold correctly disabled for a pending candidate; Save changes found, visible, enabled; zero horizontal overflow at every width; no sticky element obscures either control (elementFromPoint at each button's center returns the button).

**Regression tests:**
- New `src/viewerCss.test.ts` (3 tests, same file-reading pattern as `redirects.test.ts`; jsdom cannot evaluate the real cascade): pins that the primary style is declared as `.btn.btn-primary` with the accent background and white text in one rule, that no lone `.btn-primary {` declaration returns, and documents the legacy container rule that makes the doubled class necessary. Fails on the old stylesheet (verified by stash: 2 of 3 fail), passes on the fix.
- `src/pages/DiscoveryCandidateDetailPage.test.tsx`: added a test pinning the DOM side of the contract — for a pending candidate with no pairs, the Select button carries `btn` + `btn-primary` inside `.decision-actions` and Select/Hold/Reject are enabled (existing tests already covered the decide POSTs and the held/pair-blocked explanations; none were changed).
- `src/pages/BeerDetailPage.test.tsx`: added `apiPost` to the existing client mock (additive only) and a test that renders the editor with `writes_enabled: true`, asserts Save changes is present, enabled, `btn btn-primary` inside `.decision-actions`, then makes a routine description edit with a reason and asserts the exact POST to `/catalog/change-options/beers/7/requests`.

#### Gates (baseline on master vs final, each run separately with a hard timeout)

| Gate | Baseline (633753b) | Final |
| --- | --- | --- |
| Server `npx jest` (bare) | 324 passed / 39 skipped; 1 suite failed to compile (see note) | **328 passed / 46 skipped, 27 suites passed, 0 failed** |
| Client `CI=true npm test` | 31 suites / 166 tests, all passed | **32 suites / 171 tests, all passed** |
| Client `CI=true npm run build` | (harness builds compiled during reproduction) | **Compiled successfully** |
| `tsc --noEmit` server + client | — | **both clean** |

Baseline note: at baseline, `test/catalogChanges.integration.test.ts` failed to compile because the shared generated Prisma client in the symlinked `node_modules` predated PR #38's schema (missing `catalog_change_events`). That is a stale-`prisma generate` artifact of the shared install, not a code failure; the reproduction runner ran `prisma generate`, after which the suite compiles and skips cleanly without its DB env vars (hence 46 skipped vs 39).

#### Screenshots

`~/workspace/admin-image-workflow/qa-screenshots-adminfix/` — 24 captures: both pages × desktop 1440 / 440px / 390px × before/after × full-page and viewport. Before shots show the blank primary buttons; after shots show "Select candidate" and "Save changes" as filled accent buttons with readable labels at all widths. The harness shell is fixture markup mirroring AdminLayout class names (the real layout needs a signed-in Firebase admin); the pages and CSS are the real ones. The harness build needs dummy `REACT_APP_*` Firebase env values or the bundle throws `auth/invalid-api-key` before rendering; noted here because it also affects any future harness pass.

#### Follow-ups (not blockers, nothing invented)

- The editor's "Change saved and recorded in the audit." message does not survive a successful save: `BeerDetailPage` swaps to its page-level Loading state on reload, unmounting `CatalogEditor` and its message state, so after saving, the editor remounts silently. Pre-existing behavior, spotted while writing the Issue 3 test (which therefore asserts the POST and the restored enabled button instead of the message). Fixing it means keeping the page mounted during reload or lifting the message; left for a separate change.
- Upgrading Prisma past 4.14 (or enabling the filtered-relation-count preview) would let the projections use filtered `_count` again, but that is a dependency decision for the repo owners; the groupBy approach works on the pinned version and keeps the response shape identical.
- Issue 1's root cause is code, not grants or schema, so no DDL is needed anywhere; production needs only the fixed server build deployed through the normal gate.
