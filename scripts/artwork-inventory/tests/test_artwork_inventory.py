"""Tests for the Batch 1 artwork inventory scanner.

Fixtures are synthetic or tiny well-known 1x1 images embedded below. No
real artwork, no network, no files outside the temporary scan root.
"""
import base64
import json
import os
import struct
import sys
import tempfile
import unittest
import unittest.mock
import zlib
from pathlib import Path

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

import artwork_inventory as inv  # noqa: I001


# ---------------------------------------------------------------------------
# Fixture generators: structurally complete files, not just headers
# ---------------------------------------------------------------------------

def _png_chunk(chunk_type: bytes, data: bytes, crc_delta: int = 0) -> bytes:
    crc = (zlib.crc32(chunk_type + data) + crc_delta) & 0xFFFFFFFF
    return struct.pack(">I", len(data)) + chunk_type + data + struct.pack(">I", crc)


def make_png(width=4, height=3, color_type=6, trns=False):
    ihdr = struct.pack(">IIBBBBB", width, height, 8, color_type, 0, 0, 0)
    channels = {0: 1, 2: 3, 3: 1, 4: 2, 6: 4}[color_type]
    raw = b"".join(b"\x00" + b"\x7f" * (width * channels) for _ in range(height))
    parts = [b"\x89PNG\r\n\x1a\n", _png_chunk(b"IHDR", ihdr)]
    if trns:
        parts.append(_png_chunk(b"tRNS", b"\x00\x00"))
    parts.append(_png_chunk(b"IDAT", zlib.compress(raw)))
    parts.append(_png_chunk(b"IEND", b""))
    return b"".join(parts)


def make_jpeg(width=640, height=480, entropy=b"\x11\x22\xff\x00\x33\xff\xd0\x44"):
    app0 = b"\xff\xe0" + struct.pack(">H", 16) + b"JFIF\x00" + b"\x00" * 9
    sof = (
        b"\xff\xc0" + struct.pack(">H", 17) + b"\x08"
        + struct.pack(">HH", height, width) + b"\x03" + b"\x00" * 9
    )
    sos = b"\xff\xda" + struct.pack(">H", 12) + b"\x03" + b"\x00" * 7
    return b"\xff\xd8" + app0 + sof + sos + entropy + b"\xff\xd9"


def make_gif(width=10, height=10, transparent=False):
    header = b"GIF89a" + struct.pack("<HH", width, height) + b"\x00\x00\x00"
    gce = b"\x21\xf9\x04" + bytes([1 if transparent else 0]) + b"\x00\x00\x00\x00"
    image = (
        b"\x2c" + struct.pack("<HHHH", 0, 0, width, height) + b"\x00"
        + b"\x02" + b"\x02\x44\x01" + b"\x00"
    )
    return header + gce + image + b"\x3b"


def make_webp_vp8x(width=100, height=50, alpha=True):
    flags = 0x10 if alpha else 0x00
    payload = (
        bytes([flags]) + b"\x00\x00\x00"
        + (width - 1).to_bytes(3, "little")
        + (height - 1).to_bytes(3, "little")
    )
    chunk = b"VP8X" + struct.pack("<I", len(payload)) + payload
    # A complete file also carries an image chunk after VP8X.
    vp8l_payload = b"\x2f" + (
        (width - 1) | ((height - 1) << 14) | ((1 if alpha else 0) << 28)
    ).to_bytes(4, "little")
    chunk += b"VP8L" + struct.pack("<I", len(vp8l_payload)) + vp8l_payload
    if len(vp8l_payload) % 2:
        chunk += b"\x00"
    return b"RIFF" + struct.pack("<I", 4 + len(chunk)) + b"WEBP" + chunk


def make_webp_vp8l(width=17, height=9, alpha=True):
    bits = (width - 1) | ((height - 1) << 14) | ((1 if alpha else 0) << 28)
    payload = b"\x2f" + bits.to_bytes(4, "little")
    chunk = b"VP8L" + struct.pack("<I", len(payload)) + payload
    if len(payload) % 2:
        chunk += b"\x00"
    return b"RIFF" + struct.pack("<I", 4 + len(chunk)) + b"WEBP" + chunk


def make_bmp(width=8, height=8, bpp=32):
    row_bytes = ((width * bpp + 31) // 32) * 4
    pixel_bytes = row_bytes * height
    dib = (
        struct.pack("<IiiHH", 40, width, height, 1, bpp)
        + struct.pack("<IIiiII", 0, pixel_bytes, 2835, 2835, 0, 0)
    )
    offset = 14 + len(dib)
    header = b"BM" + struct.pack("<IHHI", offset + pixel_bytes, 0, 0, offset)
    return header + dib + b"\x00" * pixel_bytes


# Tiny real encoder outputs (1x1), widely used test images.
REAL_PNG_1X1 = base64.b64decode(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8"
    "AAAAASUVORK5CYII="
)
REAL_JPEG_1X1 = base64.b64decode(
    "/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////"
    "2wBDAf//////////////////////////////////////////////////////////////////////////////////////wAARCAABAAEDASIAAhEBAxEB/8QAFAAB"
    "AAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/xAAUAQEAAAAAAAAAAAAAAAAAAAAA/8QAFBEBAAAAAAAAAAAAAAAAAAAAAP/aAAwDAQACEQMRAD8AvwH/2Q=="
)
REAL_GIF_1X1 = base64.b64decode(
    "R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7"
)


class ScannerTestCase(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.base = Path(self._tmp.name)
        self.root = self.base / "vault"
        self.root.mkdir()

    def tearDown(self):
        self._tmp.cleanup()

    def write(self, relative, data: bytes) -> Path:
        path = self.root / relative
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(data)
        return path

    def scan(self, annotations=None):
        return inv.scan(self.root, annotations or {})

    def run_cli(self, *extra):
        return inv.main([
            "scan", str(self.root),
            "--out", str(self.base / "manifest.json"),
            *extra,
        ])


class TestStructuralValidation(ScannerTestCase):
    def test_supported_formats_dimensions_and_alpha(self):
        self.write("a.png", make_png(4, 3, color_type=6))
        self.write("b.png", make_png(4, 3, color_type=2))
        self.write("c.png", make_png(4, 3, color_type=2, trns=True))
        self.write("d.jpg", make_jpeg(640, 480))
        self.write("e.gif", make_gif(10, 10, transparent=True))
        self.write("f.gif", make_gif(10, 10, transparent=False))
        self.write("g.webp", make_webp_vp8x(100, 50, alpha=True))
        self.write("h.webp", make_webp_vp8l(17, 9, alpha=False))
        self.write("i.bmp", make_bmp(8, 8, bpp=32))
        self.write("j.bmp", make_bmp(8, 8, bpp=24))

        manifest, report = self.scan()
        by_name = {a["file_name"]: a for a in manifest["assets"]}
        self.assertEqual(report["summary"]["errors"], 0)
        self.assertEqual(len(by_name), 10)
        self.assertTrue(by_name["a.png"]["alpha_channel"])
        self.assertFalse(by_name["b.png"]["alpha_channel"])
        self.assertTrue(by_name["c.png"]["alpha_channel"])
        self.assertEqual((by_name["d.jpg"]["width"], by_name["d.jpg"]["height"]),
                         (640, 480))
        self.assertTrue(by_name["e.gif"]["alpha_channel"])
        self.assertFalse(by_name["f.gif"]["alpha_channel"])
        self.assertEqual((by_name["g.webp"]["width"], by_name["g.webp"]["height"]),
                         (100, 50))
        self.assertTrue(by_name["g.webp"]["alpha_channel"])
        self.assertEqual((by_name["h.webp"]["width"], by_name["h.webp"]["height"]),
                         (17, 9))
        self.assertFalse(by_name["h.webp"]["alpha_channel"])
        self.assertTrue(by_name["i.bmp"]["alpha_channel"])
        self.assertFalse(by_name["j.bmp"]["alpha_channel"])
        for asset in manifest["assets"]:
            self.assertIsNone(asset["transparent_pixels"])
            # Identity is the full hash, never a prefix.
            self.assertEqual(asset["asset_id"], "sha256:" + asset["sha256"])
            self.assertEqual(len(asset["sha256"]), 64)

    def test_real_encoder_outputs_pass(self):
        self.write("real.png", REAL_PNG_1X1)
        self.write("real.jpg", REAL_JPEG_1X1)
        self.write("real.gif", REAL_GIF_1X1)
        manifest, report = self.scan()
        self.assertEqual(report["summary"]["errors"], 0,
                         msg=str(manifest["errors"]))
        self.assertEqual(len(manifest["assets"]), 3)

    def test_truncated_and_malformed_files_are_errors(self):
        good_png = make_png()
        ihdr = struct.pack(">IIBBBBB", 4, 3, 8, 6, 0, 0, 0)
        cases = {
            "png-truncated.png": good_png[:len(good_png) - 10],
            "png-no-iend.png": good_png[:-12],
            "png-bad-crc.png": (
                b"\x89PNG\r\n\x1a\n" + _png_chunk(b"IHDR", ihdr, crc_delta=1)
                + _png_chunk(b"IDAT", zlib.compress(b"\x00" * 16))
                + _png_chunk(b"IEND", b"")
            ),
            "png-trailing.png": good_png + b"junk",
            "png-no-idat.png": (
                b"\x89PNG\r\n\x1a\n" + _png_chunk(b"IHDR", ihdr)
                + _png_chunk(b"IEND", b"")
            ),
            "jpg-truncated.jpg": make_jpeg()[:-4],
            "jpg-no-eoi.jpg": make_jpeg()[:-2],
            "jpg-trailing.jpg": make_jpeg() + b"junk",
            "gif-truncated.gif": make_gif()[:-3],
            "gif-no-trailer.gif": make_gif()[:-1],
            "webp-truncated.webp": make_webp_vp8l()[:-3],
            "webp-riff-size.webp": make_webp_vp8l() + b"\x00\x00",
            "bmp-truncated.bmp": make_bmp()[:-10],
        }
        for name, data in cases.items():
            self.write(name, data)
        manifest, report = self.scan()
        self.assertEqual(manifest["assets"], [])
        self.assertEqual(
            {e["file_name"] for e in manifest["errors"]}, set(cases))
        for error in manifest["errors"]:
            self.assertTrue(
                any(word in error["error"] for word in
                    ("truncated", "malformed", "CRC")),
                msg=f"{error['file_name']}: {error['error']}",
            )
        self.assertEqual(report["summary"]["errors"], len(cases))

    def test_no_inference_from_filename(self):
        self.write("Scene - Daytona - Night (Gold on Navy).png", make_png())
        manifest, _ = self.scan()
        asset = manifest["assets"][0]
        self.assertIsNone(asset["candidate_role"])
        self.assertIsNone(asset["variant_theme"])
        self.assertEqual(asset["kind"], "unknown")
        self.assertEqual(asset["rights_status"], "unknown")
        self.assertEqual(asset["status"], "unreviewed")

    def test_extension_mismatch_reported_content_wins(self):
        self.write("actually-a-png.jpg", make_png())
        manifest, _ = self.scan()
        asset = manifest["assets"][0]
        self.assertEqual(asset["format"], "png")
        self.assertIn("extension_mismatch", asset)


class TestOrderingAndContainment(ScannerTestCase):
    def test_corrupt_and_unsupported_reported_not_fatal(self):
        self.write("good.png", make_png())
        self.write("notes.txt", b"hello")
        self.write("vector.svg", b"<svg xmlns='http://www.w3.org/2000/svg'/>")
        manifest, report = self.scan()
        self.assertEqual(len(manifest["assets"]), 1)
        self.assertEqual({e["file_name"] for e in manifest["errors"]},
                         {"notes.txt", "vector.svg"})
        self.assertEqual(report["summary"]["errors"], 2)

    def test_nested_paths_stable_sorted_order(self):
        self.write("z/last.png", make_png())
        self.write("a/first.png", make_png(5, 5))
        self.write("a/nested/mid.png", make_png(6, 6))
        self.write("top.png", make_png(7, 7))
        manifest, _ = self.scan()
        paths = [a["relative_path"] for a in manifest["assets"]]
        self.assertEqual(paths, sorted(paths))

    def test_deterministic_output(self):
        self.write("x.png", make_png())
        self.write("y.jpg", make_jpeg())
        first = self.scan()
        second = self.scan()
        encode = lambda payload: json.dumps(payload, indent=2, sort_keys=True)
        self.assertEqual(encode(first[0]), encode(second[0]))
        self.assertEqual(encode(first[1]), encode(second[1]))

    def test_symlink_outside_root_not_read(self):
        outside = self.base / "outside.png"
        outside.write_bytes(make_png())
        try:
            os.symlink(outside, self.root / "escape.png")
        except OSError:
            self.skipTest("symlinks unavailable")
        self.write("inside.png", make_png(9, 9))
        manifest, _ = self.scan()
        self.assertEqual([a["file_name"] for a in manifest["assets"]],
                         ["inside.png"])
        self.assertIn("outside the scan root", manifest["errors"][0]["error"])


class TestDuplicatesAndAnnotations(ScannerTestCase):
    def test_duplicate_bytes_reported_not_merged(self):
        data = make_png()
        self.write("one.png", data)
        self.write("copy/two.png", data)
        manifest, report = self.scan()
        self.assertEqual(len(manifest["assets"]), 2)
        self.assertEqual(report["summary"]["duplicate_groups"], 1)
        self.assertEqual(report["duplicate_groups"][0]["paths"],
                         ["copy/two.png", "one.png"])
        self.assertEqual(len({a["asset_id"] for a in manifest["assets"]}), 1)

    def test_annotation_merge_and_missing_metadata(self):
        self.write("scene.png", make_png())
        manifest, report = self.scan()
        asset_id = manifest["assets"][0]["asset_id"]
        self.assertEqual(report["summary"]["unassigned_roles"], 1)

        annotations = {asset_id: {
            "candidate_role": "scene",
            "variant_theme": "night",
            "kind": "individual",
            "proposed_slot": "collection_card.scene",
            "group_id": "scene:example",
            "provenance": {"source_id": "synthetic-1", "source_url": None},
            "rights_status": "owned",
            "status": "candidate",
            "notes": "synthetic fixture",
        }}
        manifest, report = self.scan(annotations)
        self.assertEqual(manifest["assets"][0]["candidate_role"], "scene")
        self.assertEqual(report["summary"]["unassigned_roles"], 0)
        self.assertEqual(report["summary"]["incomplete_metadata"], 0)
        self.assertEqual(len(report["unpaired_day_night_groups"]), 1)

    def test_rename_keeps_annotation_changed_bytes_orphans_it(self):
        path = self.write("before.png", make_png())
        manifest, _ = self.scan()
        asset_id = manifest["assets"][0]["asset_id"]
        annotations = {asset_id: {"candidate_role": "scene"}}

        path.rename(self.root / "after.png")
        manifest, report = self.scan(annotations)
        self.assertEqual(manifest["assets"][0]["candidate_role"], "scene")
        self.assertEqual(report["orphaned_annotations"], [])

        (self.root / "after.png").write_bytes(make_png(9, 9))
        manifest, report = self.scan(annotations)
        self.assertIsNone(manifest["assets"][0]["candidate_role"])
        self.assertEqual(report["orphaned_annotations"], [asset_id])

    def test_likely_sheet_is_suggestion_only(self):
        self.write("Glassware - Full Set Sheet.png", make_png(800, 600))
        self.write("wide.png", make_png(2240, 1136))
        manifest, report = self.scan()
        suggested = {s["relative_path"]
                     for s in report["likely_sheets_suggestions"]}
        self.assertEqual(suggested,
                         {"Glassware - Full Set Sheet.png", "wide.png"})
        for asset in manifest["assets"]:
            self.assertEqual(asset["kind"], "unknown")


class TestAnnotationValidation(ScannerTestCase):
    def write_annotations(self, payload) -> Path:
        path = self.base / "annotations.json"
        path.write_text(json.dumps(payload))
        return path

    def assert_invalid(self, payload):
        self.write("a.png", make_png())
        path = self.write_annotations(payload)
        code = self.run_cli("--annotations", str(path))
        self.assertEqual(code, 2)
        # Nothing is written on invalid input.
        self.assertFalse((self.base / "manifest.json").exists())

    def test_valid_annotations_accepted(self):
        self.write("a.png", make_png())
        manifest, _ = self.scan()
        asset_id = manifest["assets"][0]["asset_id"]
        path = self.write_annotations({
            "schema_version": 1,
            "annotations": {asset_id: {"candidate_role": "scene"}},
        })
        self.assertEqual(self.run_cli("--annotations", str(path)), 0)

    def test_invalid_structures_rejected(self):
        good_key = "sha256:" + "a" * 64
        cases = [
            {"schema_version": 2, "annotations": {}},
            {"schema_version": "1", "annotations": {}},
            {"schema_version": True, "annotations": {}},
            {"schema_version": 1},
            {"schema_version": 1, "annotations": [], },
            {"schema_version": 1, "annotations": {}, "extra": 1},
            # Truncated prefix keys are not identities.
            {"schema_version": 1,
             "annotations": {"sha256:" + "a" * 16: {}}},
            {"schema_version": 1, "annotations": {"not-a-hash": {}}},
            {"schema_version": 1,
             "annotations": {good_key: {"bogus_field": 1}}},
            {"schema_version": 1,
             "annotations": {good_key: {"candidate_role": 42}}},
            {"schema_version": 1,
             "annotations": {good_key: {"candidate_role": "  "}}},
            {"schema_version": 1,
             "annotations": {good_key: {"variant_theme": "dusk"}}},
            {"schema_version": 1,
             "annotations": {good_key: {"kind": "collage"}}},
            {"schema_version": 1,
             "annotations": {good_key: {"rights_status": "probably"}}},
            {"schema_version": 1,
             "annotations": {good_key: {"status": "published"}}},
            {"schema_version": 1,
             "annotations": {good_key: {"provenance": "drive"}}},
            {"schema_version": 1,
             "annotations": {good_key: {"provenance": {"source_id": "x"}}}},
            {"schema_version": 1,
             "annotations": {good_key: {"provenance": {
                 "source_id": 7, "source_url": None}}}},
            {"schema_version": 1,
             "annotations": {good_key: {"provenance": {
                 "source_id": None, "source_url": None, "extra": 1}}}},
            {"schema_version": 1,
             "annotations": {good_key: "scene"}},
        ]
        for payload in cases:
            with self.subTest(payload=str(payload)[:80]):
                self.assert_invalid(payload)


class TestDestinationSafety(ScannerTestCase):
    def test_output_inside_root_rejected(self):
        self.write("a.png", make_png())
        code = inv.main([
            "scan", str(self.root),
            "--out", str(self.root / "manifest.json"),
        ])
        self.assertEqual(code, 2)
        self.assertFalse((self.root / "manifest.json").exists())

    def test_output_inside_root_via_symlink_rejected(self):
        self.write("a.png", make_png())
        link = self.base / "vault-link"
        try:
            os.symlink(self.root, link)
        except OSError:
            self.skipTest("symlinks unavailable")
        code = inv.main([
            "scan", str(self.root),
            "--out", str(link / "manifest.json"),
        ])
        self.assertEqual(code, 2)
        self.assertFalse((self.root / "manifest.json").exists())

    def test_report_inside_root_rejected_before_any_write(self):
        self.write("a.png", make_png())
        code = inv.main([
            "scan", str(self.root),
            "--out", str(self.base / "manifest.json"),
            "--report", str(self.root / "report.json"),
        ])
        self.assertEqual(code, 2)
        # The valid manifest destination must not be written either.
        self.assertFalse((self.base / "manifest.json").exists())

    def test_outputs_must_not_be_same_file(self):
        self.write("a.png", make_png())
        same = self.base / "same.json"
        code = inv.main([
            "scan", str(self.root),
            "--out", str(same), "--report", str(same),
        ])
        self.assertEqual(code, 2)
        self.assertFalse(same.exists())

    def test_output_must_not_overwrite_annotations(self):
        self.write("a.png", make_png())
        annotations = self.base / "annotations.json"
        annotations.write_text(json.dumps(
            {"schema_version": 1, "annotations": {}}))
        original = annotations.read_text()
        code = inv.main([
            "scan", str(self.root),
            "--out", str(annotations),
            "--annotations", str(annotations),
        ])
        self.assertEqual(code, 2)
        self.assertEqual(annotations.read_text(), original)

    def test_output_symlink_to_annotations_rejected(self):
        self.write("a.png", make_png())
        annotations = self.base / "annotations.json"
        annotations.write_text(json.dumps(
            {"schema_version": 1, "annotations": {}}))
        link = self.base / "out-link.json"
        try:
            os.symlink(annotations, link)
        except OSError:
            self.skipTest("symlinks unavailable")
        code = inv.main([
            "scan", str(self.root),
            "--out", str(link),
            "--annotations", str(annotations),
        ])
        self.assertEqual(code, 2)

    def test_existing_directory_destination_rejected(self):
        self.write("a.png", make_png())
        code = inv.main([
            "scan", str(self.root), "--out", str(self.base),
        ])
        self.assertEqual(code, 2)

    def test_existing_file_outside_root_may_be_overwritten(self):
        self.write("a.png", make_png())
        out = self.base / "manifest.json"
        out.write_text("previous run")
        code = inv.main(["scan", str(self.root), "--out", str(out)])
        self.assertEqual(code, 0)
        self.assertIn('"assets"', out.read_text())

    def test_missing_output_directory_rejected(self):
        self.write("a.png", make_png())
        code = inv.main([
            "scan", str(self.root),
            "--out", str(self.base / "nope" / "manifest.json"),
        ])
        self.assertEqual(code, 2)


class TestCli(ScannerTestCase):
    def test_invalid_root_exit_code(self):
        code = inv.main([
            "scan", str(self.root / "does-not-exist"),
            "--out", str(self.base / "m.json"),
        ])
        self.assertEqual(code, 2)

    def test_root_must_be_directory(self):
        file_path = self.write("a.png", make_png())
        code = inv.main([
            "scan", str(file_path), "--out", str(self.base / "m.json"),
        ])
        self.assertEqual(code, 2)

    def test_writes_only_to_supplied_destinations(self):
        self.write("a.png", make_png())
        out_dir = self.base / "out"
        out_dir.mkdir()
        code = inv.main([
            "scan", str(self.root),
            "--out", str(out_dir / "manifest.json"),
            "--report", str(out_dir / "report.json"),
        ])
        self.assertEqual(code, 0)
        self.assertEqual(sorted(p.name for p in out_dir.iterdir()),
                         ["manifest.json", "report.json"])
        self.assertEqual([p.name for p in self.root.iterdir()], ["a.png"])


class TestExamples(unittest.TestCase):
    def test_example_files_are_synthetic_and_well_formed(self):
        examples = Path(__file__).parent.parent / "examples"
        manifest = json.loads((examples / "manifest.example.json").read_text())
        self.assertEqual(manifest["schema_version"], 1)
        required = {
            "asset_id", "relative_path", "file_name", "byte_size", "format",
            "width", "height", "alpha_channel", "transparent_pixels",
            "sha256", "candidate_role", "variant_theme", "kind",
            "proposed_slot", "group_id", "provenance", "rights_status",
            "status", "notes",
        }
        for asset in manifest["assets"]:
            self.assertTrue(required.issubset(asset.keys()))
            self.assertIn("synthetic", asset["relative_path"])
            self.assertRegex(asset["asset_id"], r"^sha256:[0-9a-f]{64}$")
        annotations = json.loads(
            (examples / "annotations.example.json").read_text())
        self.assertEqual(annotations["schema_version"], 1)
        for key, value in annotations["annotations"].items():
            self.assertRegex(key, r"^(sha256:[0-9a-f]{64}|[0-9a-f]{64})$")
            self.assertTrue(set(value).issubset(set(inv.ANNOTATION_FIELDS)))


class TestHardLinkAliasesAndWriteFailures(ScannerTestCase):
    def hard_link(self, source: Path, link: Path):
        try:
            os.link(source, link)
        except OSError:
            self.skipTest("hard links unavailable")

    def test_output_hard_link_to_annotations_rejected(self):
        self.write("a.png", make_png())
        annotations = self.base / "annotations.json"
        annotations.write_text(json.dumps(
            {"schema_version": 1, "annotations": {}}))
        original = annotations.read_text()
        link = self.base / "manifest.json"
        self.hard_link(annotations, link)
        code = inv.main([
            "scan", str(self.root),
            "--out", str(link),
            "--annotations", str(annotations),
        ])
        self.assertEqual(code, 2)
        self.assertEqual(annotations.read_text(), original)

    def test_outputs_hard_linked_to_each_other_rejected(self):
        self.write("a.png", make_png())
        manifest = self.base / "manifest.json"
        manifest.write_text("previous")
        report = self.base / "report.json"
        self.hard_link(manifest, report)
        code = inv.main([
            "scan", str(self.root),
            "--out", str(manifest), "--report", str(report),
        ])
        self.assertEqual(code, 2)
        self.assertEqual(manifest.read_text(), "previous")

    def test_output_hard_link_to_artwork_rejected(self):
        artwork = self.write("a.png", make_png())
        original = artwork.read_bytes()
        link = self.base / "manifest.json"
        self.hard_link(artwork, link)
        code = inv.main(["scan", str(self.root), "--out", str(link)])
        self.assertEqual(code, 2)
        self.assertEqual(artwork.read_bytes(), original)

    def test_failing_second_output_staging_writes_nothing(self):
        self.write("a.png", make_png())
        manifest = self.base / "manifest.json"
        manifest.write_text("previous manifest")
        report_dir = self.base / "report-dir"
        report_dir.mkdir()
        report = report_dir / "report.json"
        real_stage = inv._stage
        calls = {"count": 0}

        def failing_stage(payload, destination):
            calls["count"] += 1
            if calls["count"] == 2:
                raise inv.ScanInputError("simulated staging failure")
            return real_stage(payload, destination)

        with unittest.mock.patch.object(inv, "_stage", failing_stage):
            code = inv.main([
                "scan", str(self.root),
                "--out", str(manifest), "--report", str(report),
            ])
        self.assertEqual(code, 2)
        self.assertEqual(manifest.read_text(), "previous manifest")
        self.assertFalse(report.exists())
        # No staged temp files left behind.
        leftovers = [p for p in self.base.rglob(".artwork-inventory-*")]
        self.assertEqual(leftovers, [])

    def test_failing_second_publication_rolls_back_first(self):
        self.write("a.png", make_png())
        manifest = self.base / "manifest.json"
        manifest.write_text("previous manifest")
        report = self.base / "report.json"
        real_replace = os.replace
        calls = {"count": 0}

        def failing_replace(src, dst):
            calls["count"] += 1
            if calls["count"] == 2:
                raise OSError("simulated rename failure")
            return real_replace(src, dst)

        with unittest.mock.patch.object(inv.os, "replace", failing_replace):
            code = inv.main([
                "scan", str(self.root),
                "--out", str(manifest), "--report", str(report),
            ])
        self.assertEqual(code, 2)
        self.assertEqual(manifest.read_text(), "previous manifest")
        self.assertFalse(report.exists())

    def test_rollback_removes_newly_created_first_output(self):
        self.write("a.png", make_png())
        manifest = self.base / "manifest.json"
        report = self.base / "report.json"
        real_replace = os.replace
        calls = {"count": 0}

        def failing_replace(src, dst):
            calls["count"] += 1
            if calls["count"] == 2:
                raise OSError("simulated rename failure")
            return real_replace(src, dst)

        with unittest.mock.patch.object(inv.os, "replace", failing_replace):
            code = inv.main([
                "scan", str(self.root),
                "--out", str(manifest), "--report", str(report),
            ])
        self.assertEqual(code, 2)
        self.assertFalse(manifest.exists())
        self.assertFalse(report.exists())


if __name__ == "__main__":
    unittest.main()
