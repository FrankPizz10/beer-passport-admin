# P2 approved asset inventory and policy kit (Dec 30, 2026)

First wave prepared: 17 identities, 34 Day/Night masters.
Registry SHA-256: 821c22f8c60717d998d4b0e74a61385b0c93ec03c2716ed43d4c042d9a7bbad6
Per-document digests verified against Node JSON.stringify 17/17 (tests/test_policy_prep.py).

| ID | Role | Variants | Slot (proposed, Frank review) | Validation |
|---|---|---|---|---|
| AV-01..AV-13 | avatar | day+night 1024 RGBA | avatar.profile 96x96 contain | hashes 26/26 match manifest |
| HERO-01 | scene | day+night 2048x1024 | home.hero 360x180 contain | hashes match |
| VISA-01 | collection_stamp | day+night 768x1024 | stamp.generic 96x128 contain | hashes match |
| VISA-02 | collection_stamp | day+night | stamp.library (library-only) | hashes match |
| VISA-03 | collection_stamp | day+night | stamp.library (library-only) | hashes match |

Provenance: owner_confirmed (Frank + Muse, no third-party art/text/marks), not independent legal verification.
Drive verified: avatars folder 28 files (26 masters+manifest+contact), UI 10, hero/visa 10.
Assignment vs derivative slot: intended assignment VISA-01 -> global.stamp.generic (three-segment assignment target, resolver slotRoles); derivative slot stamp.generic (two-segment, review.ts/ingestion.ts regex). HERO-01 scene -> home.hero. VISA-02/03 library-only, derivative stamp.library, no assignment. See first-wave-assignments.json. Slot sizes provisional pending composition calibration, Frank review required before ingestion.

Avatar safe-circle (server radius formula, limit 409.6px): exceeds on 15/26 variants
(AV-01 both, AV-02 night, AV-03 both, AV-04 night, AV-05 both, AV-07 both, AV-08 day,
AV-11 both, AV-13 night; radii 411.3-483.6). Earlier report said 8; measurement method
differs. Masters preserved; server ingestion fits derivatives. No master edits.

Classification: managed preparation 17 identities above. Bundled-only: UI-01..04 and
screen packages (DC/UP/LG/BD/SO/AC/SS/LG-MUG), app icon, splash. Awaiting review:
scenes, glassware, brewery art, per-collection stamps, passport covers (older vault,
verify DEC-009). Source-only: contact/source sheets, previews. Blocked: none in first wave.

## P3 handoff commands
1. Download approved masters from Drive folders in first-wave-mapping.json provenance.
2. Scan: python3 artwork_inventory.py --help (manifest v1, annotations reviewed).
3. Prepare: python3 policy_prep.py first-wave-mapping.json --registry-out registry.json --ledger-out ledger.json
4. Verify registry_sha256 matches ledger; Frank reviews mapping, slot sizes, digests.
5. P3 registers policy by per-document digest, ingests masters. No auto-approval.
Re-run after any source change; hash mismatch fails closed.

## Review corrections (Dec 30, 2026)
HERO-01 role corrected screen_art -> scene (home.hero global scene). Registry regenerated SHA-256 821c22f8c60717d998d4b0e74a61385b0c93ec03c2716ed43d4c042d9a7bbad6; 17 document digests Node-verified in tests.
Source binding: policy_prep.py --manifest <scanner-manifest.json> --source-dir <masters> verifies manifest v1, approved individual kind, role/variant/proposed_slot, provenance sourceId/URL, rights, safe paths, full SHA-256 and byte size of original bytes; fails closed. Synthetic fixture tests cover provenance mismatch and changed bytes.
Safe-circle: Server radius() measures outer corners of nontransparent pixels (dx=|x+0.5-w/2|+0.5), threshold 409.6. Remeasured 26 masters: 15 exceed (AV-01 both 471.4/426.1, AV-02 night 417.9, AV-03 both 433.6/427.1, AV-04 night 424.7, AV-05 both 458.1/446.8, AV-07 both 476.1/476.2, AV-08 day 410.6, AV-11 both 435.6/414.1, AV-13 night 482.9). Earlier 8-variant report used pixel-center/bbox method; preserved as historical. Fitting required for all 15; previews local from fitted output in P3.
P3 command: python3 policy_prep.py first-wave-mapping.json --manifest manifest.json --source-dir ./masters --registry-out registry.json --ledger-out ledger.json
Provisional slot sizes still require Frank review: avatar.profile 96x96, home.hero 360x180, stamp 96x128.
