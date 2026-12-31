import hashlib
import json
import shutil
import struct
import subprocess
import tempfile
import unittest
import zlib
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


class AvatarMeasurementTests(unittest.TestCase):
    def test_evidence_covers_every_mapped_master(self):
        mapping = json.loads((ROOT / "first-wave-mapping.json").read_text())
        evidence = json.loads((ROOT / "avatar-safe-circle-evidence.json").read_text())
        expected = {(d["artwork"]["identity"], v): r["sha256"]
                    for d in mapping if d["artwork"]["role"] == "avatar"
                    for v, r in d["artwork"]["variants"].items()}
        self.assertEqual(len(expected), 26)
        self.assertEqual(len(evidence), 26)
        self.assertEqual({(e["identity"], e["variant"]): e["sha256"] for e in evidence}, expected)
        for e in evidence:
            self.assertEqual((e["width"], e["height"]), (1024, 1024))
            self.assertEqual(e["within_safe_circle"], e["radius_squared"] <= 409.6 ** 2)

    @unittest.skipUnless(shutil.which("node"), "Node is required for PNG measurement")
    def test_radius_uses_outer_pixel_corners(self):
        def chunk(kind, data):
            return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))

        pixels = bytearray((1024 * 4 + 1) * 1024)
        pixels[512 * (1024 * 4 + 1) + 4] = 255
        png = (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", 1024, 1024, 8, 6, 0, 0, 0))
               + chunk(b"IDAT", zlib.compress(pixels)) + chunk(b"IEND", b""))
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "test.png"
            path.write_bytes(png)
            script = "const m=require(process.argv[1]);console.log(JSON.stringify(m.measure(require('fs').readFileSync(process.argv[2]))))"
            result = subprocess.run(["node", "-e", script, str(ROOT / "measure-avatar-safe-circle.cjs"), str(path)],
                                    check=True, capture_output=True, text=True)
            self.assertEqual(json.loads(result.stdout)["radius_squared"], 512 ** 2 + 1)
