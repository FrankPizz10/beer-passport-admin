# P2 approved asset inventory and policy kit (Dec 30, 2026)

First wave prepared: 17 identities, 34 Day/Night masters.
Registry SHA-256: fe11f5af2dae1eedd8ae7bd92229061f27a1c74ee41c8c3abd990314e26d60a3
Per-document digests verified against Node JSON.stringify 17/17 (tests/test_policy_prep.py).

| ID | Role | Variants | Slot (proposed, Frank review) | Validation |
|---|---|---|---|---|
| AV-01..AV-13 | avatar | day+night 1024 RGBA | avatar.profile 96x96 contain | hashes 26/26 match manifest |
| HERO-01 | screen_art | day+night 2048x1024 | home.hero 360x180 contain | hashes match |
| VISA-01 | collection_stamp | day+night 768x1024 | stamp.generic 96x128 contain | hashes match |
| VISA-02 | collection_stamp | day+night | stamp.library (library-only) | hashes match |
| VISA-03 | collection_stamp | day+night | stamp.library (library-only) | hashes match |

Provenance: owner_confirmed (Frank + Muse, no third-party art/text/marks), not independent legal verification.
Drive verified: avatars folder 28 files (26 masters+manifest+contact), UI 10, hero/visa 10.
Slot note: server slot regex allows one dot, so global.stamp.generic is invalid; stamp.generic used. Slot sizes provisional pending composition calibration, Frank review required before ingestion.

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
