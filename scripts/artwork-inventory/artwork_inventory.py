"""Local artwork vault inventory scanner (Batch 1).

Scans a user-provided local directory of exported artwork and writes a
deterministic, machine-readable manifest plus a findings report. Local only:
no network calls, no Drive access, and output is written only to explicitly
supplied local destinations outside the scanned root.

This tool lives in beer-passport-admin because the manifest is the input
contract for the future admin artwork import and preview workflow. The
scanner itself is not the admin integration; it produces the reviewed
inventory that a later import step will consume.

What "validation" means here, precisely: each supported file's container
structure is verified end to end (chunk/marker/block walks, length fields,
PNG CRCs, required end markers, no trailing data). Pixels are never
decoded, so a structurally valid file can still contain undecodable pixel
data, and transparent-pixel presence is reported as not measured.

The scanner records measured facts only. It never infers ownership,
approval, role, or object mappings from a filename. Reviewer knowledge
lives in a separate annotations file keyed by full SHA-256 identity, so
renames keep their annotations and changed bytes are detected as orphaned
annotations.

Exit codes:
  0  scan completed (per-file problems are reported inside the outputs)
  2  invalid input (bad root, unsafe output destination, invalid
     annotations); nothing is written
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import struct
import sys
import tempfile
import zlib
from pathlib import Path

TOOL_NAME = "artwork-inventory"
TOOL_VERSION = "0.2.0"
SCHEMA_VERSION = 1

SUPPORTED_FORMATS = ("png", "jpeg", "gif", "webp", "bmp")

ANNOTATION_FIELDS = (
    "candidate_role",
    "variant_theme",
    "kind",
    "proposed_slot",
    "group_id",
    "provenance",
    "rights_status",
    "status",
    "notes",
)

ANNOTATION_DEFAULTS = {
    "candidate_role": None,
    "variant_theme": None,
    "kind": "unknown",
    "proposed_slot": None,
    "group_id": None,
    "provenance": {"source_id": None, "source_url": None},
    "rights_status": "unknown",
    "status": "unreviewed",
    "notes": None,
}

VARIANT_THEMES = ("day", "night", "transparent", "other")
KINDS = ("sheet", "individual", "unknown")
RIGHTS_STATUSES = ("unknown", "owned", "licensed", "restricted")
STATUSES = ("unreviewed", "candidate", "approved", "rejected", "retired")

# Asset identity is the full SHA-256. No truncated prefixes anywhere, so
# identity collisions are not a practical concern and annotations can never
# attach to the wrong content through a prefix match.
ASSET_ID_PATTERN = re.compile(r"^sha256:[0-9a-f]{64}$")
ANNOTATION_KEY_PATTERN = re.compile(r"^(sha256:[0-9a-f]{64}|[0-9a-f]{64})$")


class ScanInputError(Exception):
    """Invalid user input; maps to exit code 2. Never a traceback."""


class ImageParseError(Exception):
    """A single file is malformed or truncated; reported, never fatal."""


# --------------------------------------------------------------------------
# Structural image validation (stdlib only, no pixel decoding)
# --------------------------------------------------------------------------

def parse_png(data: bytes) -> tuple[int, int, bool]:
    """Walk every chunk, verify CRCs, require IHDR first and IEND last."""
    if len(data) < 8 or data[:8] != b"\x89PNG\r\n\x1a\n":
        raise ImageParseError("not a PNG signature")
    pos = 8
    width = height = None
    alpha = False
    seen_idat = False
    first_chunk = True
    valid_color_types = {0, 2, 3, 4, 6}
    while True:
        if pos + 8 > len(data):
            raise ImageParseError("truncated PNG: chunk header incomplete")
        (length,) = struct.unpack(">I", data[pos:pos + 4])
        chunk_type = data[pos + 4:pos + 8]
        end = pos + 8 + length
        if end + 4 > len(data):
            raise ImageParseError(
                f"truncated PNG: {chunk_type.decode('latin1')} chunk "
                "extends past end of file"
            )
        chunk_data = data[pos + 8:end]
        (stored_crc,) = struct.unpack(">I", data[end:end + 4])
        actual_crc = zlib.crc32(chunk_type + chunk_data) & 0xFFFFFFFF
        if stored_crc != actual_crc:
            raise ImageParseError(
                f"malformed PNG: CRC mismatch in "
                f"{chunk_type.decode('latin1')} chunk"
            )
        if first_chunk and chunk_type != b"IHDR":
            raise ImageParseError("malformed PNG: first chunk is not IHDR")
        first_chunk = False
        if chunk_type == b"IHDR":
            if length != 13:
                raise ImageParseError("malformed PNG: IHDR length is not 13")
            width, height = struct.unpack(">II", chunk_data[:8])
            if width == 0 or height == 0:
                raise ImageParseError("malformed PNG: zero dimension")
            color_type = chunk_data[9]
            if color_type not in valid_color_types:
                raise ImageParseError(
                    f"malformed PNG: invalid color type {color_type}"
                )
            alpha = color_type in (4, 6)
        elif chunk_type == b"tRNS":
            alpha = True
        elif chunk_type == b"IDAT":
            seen_idat = True
        elif chunk_type == b"IEND":
            if end + 4 != len(data):
                raise ImageParseError(
                    "malformed PNG: trailing data after IEND"
                )
            break
        pos = end + 4
    if width is None or height is None:
        raise ImageParseError("malformed PNG: no IHDR")
    if not seen_idat:
        raise ImageParseError("malformed PNG: no IDAT image data")
    return width, height, alpha


def parse_jpeg(data: bytes) -> tuple[int, int, bool]:
    """Walk markers, require SOF before SOS, require EOI at end of file."""
    if len(data) < 4 or data[:2] != b"\xff\xd8":
        raise ImageParseError("not a JPEG signature")
    sof_markers = {0xC0, 0xC1, 0xC2, 0xC3, 0xC5, 0xC6, 0xC7,
                   0xC9, 0xCA, 0xCB, 0xCD, 0xCE, 0xCF}
    width = height = None
    pos = 2
    while True:
        if pos + 2 > len(data):
            raise ImageParseError("truncated JPEG: no EOI marker")
        if data[pos] != 0xFF:
            raise ImageParseError("malformed JPEG: expected marker")
        marker = data[pos + 1]
        if marker == 0xD9:  # EOI
            if width is None:
                raise ImageParseError("malformed JPEG: EOI before any SOF")
            if pos + 2 != len(data):
                raise ImageParseError(
                    "malformed JPEG: trailing data after EOI"
                )
            return width, height, False
        if marker == 0x01 or 0xD0 <= marker <= 0xD7:
            pos += 2
            continue
        if pos + 4 > len(data):
            raise ImageParseError("truncated JPEG: segment header incomplete")
        (length,) = struct.unpack(">H", data[pos + 2:pos + 4])
        if length < 2 or pos + 2 + length > len(data):
            raise ImageParseError("truncated JPEG: segment extends past EOF")
        if marker in sof_markers:
            if length < 7:
                raise ImageParseError("malformed JPEG: short SOF segment")
            height, width = struct.unpack(">HH", data[pos + 5:pos + 9])
            if width == 0 or height == 0:
                raise ImageParseError("malformed JPEG: zero dimension")
            pos += 2 + length
            continue
        if marker == 0xDA:  # SOS: entropy-coded data until EOI
            if width is None:
                raise ImageParseError("malformed JPEG: SOS before any SOF")
            pos += 2 + length
            while True:
                if pos + 2 > len(data):
                    raise ImageParseError(
                        "truncated JPEG: scan data ends without EOI"
                    )
                if data[pos] != 0xFF:
                    pos += 1
                    continue
                nxt = data[pos + 1]
                if nxt == 0x00 or 0xD0 <= nxt <= 0xD7:
                    pos += 2  # stuffed byte or restart marker
                    continue
                break  # a real marker ends the scan; outer loop handles it
            continue
        pos += 2 + length


def _gif_sub_blocks(data: bytes, pos: int) -> int:
    """Consume a GIF sub-block chain; return position after the terminator."""
    while True:
        if pos >= len(data):
            raise ImageParseError("truncated GIF: sub-block chain incomplete")
        size = data[pos]
        pos += 1
        if size == 0:
            return pos
        if pos + size > len(data):
            raise ImageParseError("truncated GIF: sub-block extends past EOF")
        pos += size


def parse_gif(data: bytes) -> tuple[int, int, bool]:
    """Walk header, blocks, and require the 0x3B trailer at end of file."""
    if len(data) < 13 or data[:6] not in (b"GIF87a", b"GIF89a"):
        raise ImageParseError("not a GIF signature")
    width, height = struct.unpack("<HH", data[6:10])
    if width == 0 or height == 0:
        raise ImageParseError("malformed GIF: zero dimension")
    packed = data[10]
    pos = 13
    if packed & 0x80:  # global color table
        pos += 3 * (2 ** ((packed & 0x07) + 1))
        if pos > len(data):
            raise ImageParseError("truncated GIF: global color table")
    alpha = False
    seen_image = False
    while True:
        if pos >= len(data):
            raise ImageParseError("truncated GIF: no trailer")
        introducer = data[pos]
        if introducer == 0x3B:  # trailer
            if not seen_image:
                raise ImageParseError("malformed GIF: no image descriptor")
            if pos + 1 != len(data):
                raise ImageParseError("malformed GIF: trailing data")
            return width, height, alpha
        if introducer == 0x21:  # extension (label byte, then sub-blocks)
            if pos + 2 > len(data):
                raise ImageParseError("truncated GIF: extension header")
            pos = _gif_sub_blocks(data, pos + 2)
            continue
        if introducer == 0x2C:  # image descriptor
            if pos + 10 > len(data):
                raise ImageParseError("truncated GIF: image descriptor")
            img_packed = data[pos + 9]
            pos += 10
            if img_packed & 0x80:  # local color table
                pos += 3 * (2 ** ((img_packed & 0x07) + 1))
                if pos > len(data):
                    raise ImageParseError("truncated GIF: local color table")
            if pos >= len(data):
                raise ImageParseError("truncated GIF: missing LZW code size")
            pos += 1  # LZW minimum code size
            pos = _gif_sub_blocks(data, pos)
            seen_image = True
            continue
        raise ImageParseError(
            f"malformed GIF: unknown block introducer 0x{introducer:02x}"
        )


def _gif_has_transparency(data: bytes) -> bool:
    """True when a Graphic Control Extension sets the transparent flag."""
    idx = data.find(b"\x21\xf9\x04")
    while idx != -1:
        if idx + 4 < len(data) and data[idx + 3] & 0x01:
            return True
        idx = data.find(b"\x21\xf9\x04", idx + 1)
    return False


def parse_webp(data: bytes) -> tuple[int, int, bool]:
    """Verify RIFF size and walk chunks within RIFF bounds."""
    if len(data) < 21 or data[:4] != b"RIFF" or data[8:12] != b"WEBP":
        raise ImageParseError("not a WebP signature")
    (riff_size,) = struct.unpack("<I", data[4:8])
    if riff_size + 8 != len(data):
        raise ImageParseError(
            "malformed WebP: RIFF size does not match file size "
            "(truncated or trailing data)"
        )
    width = height = None
    alpha = False
    pos = 12
    first = True
    while pos + 8 <= len(data):
        chunk = data[pos:pos + 4]
        (size,) = struct.unpack("<I", data[pos + 4:pos + 8])
        payload = data[pos + 8:pos + 8 + size]
        if len(payload) < size:
            raise ImageParseError(
                f"truncated WebP: {chunk.decode('latin1')} chunk "
                "extends past EOF"
            )
        if first and chunk not in (b"VP8X", b"VP8L", b"VP8 "):
            raise ImageParseError(
                "malformed WebP: first chunk is not VP8X, VP8L, or VP8"
            )
        if chunk == b"VP8X":
            if size < 10:
                raise ImageParseError("malformed WebP: short VP8X chunk")
            alpha = alpha or bool(payload[0] & 0x10)
            width = int.from_bytes(payload[4:7], "little") + 1
            height = int.from_bytes(payload[7:10], "little") + 1
        elif chunk == b"VP8L":
            if size < 5 or payload[0] != 0x2F:
                raise ImageParseError("malformed WebP: bad VP8L header")
            bits = int.from_bytes(payload[1:5], "little")
            width = (bits & 0x3FFF) + 1
            height = ((bits >> 14) & 0x3FFF) + 1
            alpha = alpha or bool((bits >> 28) & 0x01)
        elif chunk == b"VP8 ":
            if size < 10 or payload[3:6] != b"\x9d\x01\x2a":
                raise ImageParseError("malformed WebP: bad VP8 header")
            width = struct.unpack("<H", payload[6:8])[0] & 0x3FFF
            height = struct.unpack("<H", payload[8:10])[0] & 0x3FFF
            if width == 0 or height == 0:
                raise ImageParseError("malformed WebP: zero dimension")
        elif chunk == b"ALPH":
            alpha = True
        first = False
        pos += 8 + size + (size % 2)  # chunks are even-aligned
    if pos != len(data):
        raise ImageParseError("malformed WebP: chunk walk does not end at EOF")
    if width is None or height is None:
        raise ImageParseError("malformed WebP: no image chunk")
    return width, height, alpha


def parse_bmp(data: bytes) -> tuple[int, int, bool]:
    """Verify declared file size and pixel-data bounds."""
    if len(data) < 26 or data[:2] != b"BM":
        raise ImageParseError("not a BMP signature")
    (declared_size,) = struct.unpack("<I", data[2:6])
    (pixel_offset,) = struct.unpack("<I", data[10:14])
    (dib_size,) = struct.unpack("<I", data[14:18])
    if declared_size != 0 and declared_size != len(data):
        raise ImageParseError(
            "malformed BMP: declared file size does not match actual size"
        )
    if pixel_offset > len(data):
        raise ImageParseError("truncated BMP: pixel data offset past EOF")
    if dib_size >= 40:
        if len(data) < 54:
            raise ImageParseError("truncated BMP: header incomplete")
        width, height = struct.unpack("<ii", data[18:26])
        (bpp,) = struct.unpack("<H", data[28:30])
        (image_size,) = struct.unpack("<I", data[34:38])
        if width == 0 or height == 0:
            raise ImageParseError("malformed BMP: zero dimension")
        if image_size and pixel_offset + image_size > len(data):
            raise ImageParseError("truncated BMP: pixel data incomplete")
        return abs(width), abs(height), bpp == 32
    if dib_size == 12:
        width, height = struct.unpack("<HH", data[18:22])
        (bpp,) = struct.unpack("<H", data[24:26])
        if width == 0 or height == 0:
            raise ImageParseError("malformed BMP: zero dimension")
        return width, height, bpp == 32
    raise ImageParseError(f"unsupported BMP DIB header size {dib_size}")


PARSERS = {
    "png": parse_png,
    "jpeg": parse_jpeg,
    "gif": parse_gif,
    "webp": parse_webp,
    "bmp": parse_bmp,
}

EXTENSION_FORMATS = {
    ".png": "png",
    ".jpg": "jpeg",
    ".jpeg": "jpeg",
    ".gif": "gif",
    ".webp": "webp",
    ".bmp": "bmp",
}


def detect_format(data: bytes) -> str | None:
    """Detect format by magic bytes, never by filename."""
    if data[:8] == b"\x89PNG\r\n\x1a\n":
        return "png"
    if data[:2] == b"\xff\xd8":
        return "jpeg"
    if data[:6] in (b"GIF87a", b"GIF89a"):
        return "gif"
    if data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return "webp"
    if data[:2] == b"BM":
        return "bmp"
    return None


def validate_image(fmt: str, data: bytes) -> tuple[int, int, bool]:
    width, height, alpha = PARSERS[fmt](data)
    if fmt == "gif":
        alpha = _gif_has_transparency(data)
    return width, height, alpha


# --------------------------------------------------------------------------
# Scanning
# --------------------------------------------------------------------------

def iter_files(root: Path):
    """Yield (absolute_path, relative_posix_path) in stable sorted order.

    Symlinked directories are not descended. Symlinked files are yielded;
    the caller checks whether the target stays inside the root.
    """
    for dirpath, dirnames, filenames in os.walk(root, followlinks=False):
        dirnames.sort()
        dirnames[:] = [
            d for d in dirnames if not os.path.islink(os.path.join(dirpath, d))
        ]
        for name in sorted(filenames):
            absolute = Path(dirpath) / name
            relative = absolute.relative_to(root).as_posix()
            yield absolute, relative


def asset_id_for(sha256_hex: str) -> str:
    """Full-hash identity: stable across renames, no prefix collisions."""
    return "sha256:" + sha256_hex


def scan_file(absolute: Path, relative: str, root_real: Path) -> dict:
    base = {"relative_path": relative, "file_name": absolute.name}
    try:
        real = absolute.resolve(strict=True)
    except (OSError, RuntimeError) as exc:
        return {**base, "error": f"unresolvable path: {exc.strerror or exc}"}
    if root_real not in real.parents and real != root_real:
        return {**base, "error": "resolves outside the scan root; not read"}
    try:
        data = absolute.read_bytes()
    except OSError as exc:
        return {**base, "error": f"unreadable: {exc.strerror or exc}"}

    sha256_hex = hashlib.sha256(data).hexdigest()
    fmt = detect_format(data)
    if fmt is None:
        return {
            **base,
            "byte_size": len(data),
            "sha256": sha256_hex,
            "error": "unsupported format (no known raster signature)",
        }
    try:
        width, height, alpha = validate_image(fmt, data)
    except ImageParseError as exc:
        return {
            **base,
            "byte_size": len(data),
            "sha256": sha256_hex,
            "detected_format": fmt,
            "error": str(exc),
        }

    entry = {
        **base,
        "asset_id": asset_id_for(sha256_hex),
        "byte_size": len(data),
        "format": fmt,
        "width": width,
        "height": height,
        "alpha_channel": alpha,
        # Pixels are never decoded, so this is honestly not measured.
        "transparent_pixels": None,
        "sha256": sha256_hex,
    }
    expected = EXTENSION_FORMATS.get(absolute.suffix.lower())
    if expected is not None and expected != fmt:
        entry["extension_mismatch"] = (
            f"extension suggests {expected}, content is {fmt}"
        )
    for field in ANNOTATION_FIELDS:
        default = ANNOTATION_DEFAULTS[field]
        entry[field] = dict(default) if isinstance(default, dict) else default
    return entry


# --------------------------------------------------------------------------
# Annotation validation (complete contract, clear errors, no traceback)
# --------------------------------------------------------------------------

def _is_optional_string(value) -> bool:
    return value is None or isinstance(value, str)


def _validate_annotation(key: str, value, errors: list[str]) -> None:
    where = f"annotation {key!r}"
    if not isinstance(value, dict):
        errors.append(f"{where}: must be an object")
        return
    unknown = sorted(set(value) - set(ANNOTATION_FIELDS))
    if unknown:
        errors.append(f"{where}: unknown fields {unknown}")
    for field in ("candidate_role", "proposed_slot", "group_id", "notes"):
        if field in value and not _is_optional_string(value[field]):
            errors.append(f"{where}: {field} must be a string or null")
        elif field in ("candidate_role", "proposed_slot", "group_id") \
                and isinstance(value.get(field), str) \
                and not value[field].strip():
            errors.append(f"{where}: {field} must not be empty")
    if "variant_theme" in value and value["variant_theme"] is not None \
            and value["variant_theme"] not in VARIANT_THEMES:
        errors.append(
            f"{where}: variant_theme must be one of {list(VARIANT_THEMES)} "
            "or null"
        )
    if "kind" in value and value["kind"] not in KINDS:
        errors.append(f"{where}: kind must be one of {list(KINDS)}")
    if "rights_status" in value and value["rights_status"] not in RIGHTS_STATUSES:
        errors.append(
            f"{where}: rights_status must be one of {list(RIGHTS_STATUSES)}"
        )
    if "status" in value and value["status"] not in STATUSES:
        errors.append(f"{where}: status must be one of {list(STATUSES)}")
    if "provenance" in value:
        provenance = value["provenance"]
        if not isinstance(provenance, dict):
            errors.append(f"{where}: provenance must be an object")
        else:
            extra = sorted(set(provenance) - {"source_id", "source_url"})
            missing = sorted({"source_id", "source_url"} - set(provenance))
            if extra:
                errors.append(f"{where}: provenance unknown fields {extra}")
            if missing:
                errors.append(f"{where}: provenance missing fields {missing}")
            for field in ("source_id", "source_url"):
                if field in provenance and not _is_optional_string(
                        provenance[field]):
                    errors.append(
                        f"{where}: provenance.{field} must be a string or null"
                    )


def load_annotations(path: Path | None) -> dict:
    """Load and fully validate the annotations file against the contract."""
    if path is None:
        return {}
    try:
        raw = json.loads(path.read_text(encoding="utf-8"))
    except OSError as exc:
        raise ScanInputError(f"cannot read annotations: {exc}") from exc
    except json.JSONDecodeError as exc:
        raise ScanInputError(f"annotations are not valid JSON: {exc}") from exc

    errors: list[str] = []
    if not isinstance(raw, dict):
        raise ScanInputError("annotations file must contain a JSON object")
    extra = sorted(set(raw) - {"schema_version", "annotations"})
    if extra:
        errors.append(f"annotations file: unknown top-level fields {extra}")
    if type(raw.get("schema_version")) is not int \
            or raw.get("schema_version") != SCHEMA_VERSION:
        errors.append(f"annotations schema_version must be {SCHEMA_VERSION}")
    annotations = raw.get("annotations")
    if not isinstance(annotations, dict):
        errors.append("annotations file: 'annotations' must be an object")
        annotations = {}
    for key, value in annotations.items():
        if not ANNOTATION_KEY_PATTERN.match(key):
            errors.append(
                f"annotation key {key!r}: must be a full SHA-256 "
                "(64 hex chars, optionally prefixed with 'sha256:')"
            )
            continue
        _validate_annotation(key, value, errors)
    if errors:
        raise ScanInputError(
            "invalid annotations:\n  - " + "\n  - ".join(errors)
        )
    return annotations


def apply_annotations(assets: list[dict], annotations: dict) -> list[str]:
    """Merge annotations into assets; return orphaned annotation keys.

    Keys match the full-hash asset_id or the bare full SHA-256. A rename
    keeps the hash, so annotations survive it. Changed bytes change the
    hash, so the old annotation matches nothing and is reported orphaned
    instead of being applied to different content. Duplicate content shares
    one identity: an annotation applies to every copy, and the duplicates
    are reported separately so the duplication gets resolved.
    """
    matched: set[str] = set()
    for asset in assets:
        for key in (asset["asset_id"], asset["sha256"]):
            if key in annotations:
                matched.add(key)
                for field, value in annotations[key].items():
                    asset[field] = value
    return sorted(set(annotations) - matched)


# --------------------------------------------------------------------------
# Report
# --------------------------------------------------------------------------

def build_report(assets: list[dict], errors: list[dict],
                 orphaned: list[str]) -> dict:
    """Findings report. Heuristics are labeled as suggestions only."""
    by_hash: dict[str, list[str]] = {}
    for asset in assets:
        by_hash.setdefault(asset["sha256"], []).append(asset["relative_path"])
    duplicate_groups = [
        {"sha256": sha, "paths": sorted(paths)}
        for sha, paths in sorted(by_hash.items())
        if len(paths) > 1
    ]

    likely_sheets = []
    for asset in assets:
        reasons = []
        if "sheet" in asset["file_name"].lower():
            reasons.append("filename contains 'sheet' (heuristic)")
        width, height = asset["width"], asset["height"]
        if width >= 1600 and height > 0 and width / height >= 1.8:
            reasons.append("large wide image, possible multi-panel sheet "
                           "(heuristic)")
        if reasons and asset["kind"] == "unknown":
            likely_sheets.append(
                {"relative_path": asset["relative_path"], "reasons": reasons}
            )

    incomplete = []
    for asset in assets:
        missing = []
        if asset["candidate_role"] is None:
            missing.append("candidate_role")
        if asset["rights_status"] == "unknown":
            missing.append("rights_status")
        if asset["status"] == "unreviewed":
            missing.append("status")
        if asset["provenance"].get("source_id") is None and \
                asset["provenance"].get("source_url") is None:
            missing.append("provenance")
        if missing:
            incomplete.append(
                {"relative_path": asset["relative_path"], "missing": missing}
            )

    groups: dict[str, set] = {}
    for asset in assets:
        if asset["group_id"]:
            groups.setdefault(asset["group_id"], set()).add(
                asset["variant_theme"]
            )
    unpaired_groups = [
        {"group_id": group_id, "variants_present": sorted(
            v for v in variants if v is not None)}
        for group_id, variants in sorted(groups.items())
        if not {"day", "night"}.issubset(variants)
    ]

    return {
        "schema_version": SCHEMA_VERSION,
        "summary": {
            "assets": len(assets),
            "errors": len(errors),
            "duplicate_groups": len(duplicate_groups),
            "unassigned_roles": sum(
                1 for a in assets if a["candidate_role"] is None
            ),
            "incomplete_metadata": len(incomplete),
            "orphaned_annotations": len(orphaned),
        },
        "errors": errors,
        "duplicate_groups": duplicate_groups,
        "likely_sheets_suggestions": likely_sheets,
        "incomplete_metadata": incomplete,
        "unpaired_day_night_groups": unpaired_groups,
        "orphaned_annotations": orphaned,
    }


def scan(root: Path, annotations: dict) -> tuple[dict, dict]:
    """Scan root and return (manifest, report). Pure read of the root."""
    if not root.exists():
        raise ScanInputError(f"scan root does not exist: {root}")
    if not root.is_dir():
        raise ScanInputError(f"scan root is not a directory: {root}")
    root_real = root.resolve()

    assets: list[dict] = []
    errors: list[dict] = []
    for absolute, relative in iter_files(root):
        entry = scan_file(absolute, relative, root_real)
        if "error" in entry:
            errors.append(entry)
        else:
            assets.append(entry)
    assets.sort(key=lambda a: a["relative_path"])
    errors.sort(key=lambda e: e["relative_path"])

    orphaned = apply_annotations(assets, annotations)
    manifest = {
        "schema_version": SCHEMA_VERSION,
        "tool": {"name": TOOL_NAME, "version": TOOL_VERSION},
        "supported_formats": list(SUPPORTED_FORMATS),
        "assets": assets,
        "errors": errors,
    }
    report = build_report(assets, errors, orphaned)
    return manifest, report


# --------------------------------------------------------------------------
# Output destination safety and staged publication
# --------------------------------------------------------------------------

def _identity(path: Path):
    """(device, inode) for an existing path, else None.

    Two different paths with the same identity are the same file: hard
    links, or a symlink to the same target. Path comparison alone cannot
    see hard links, so alias checks compare identities.
    """
    try:
        stat = path.stat()
    except OSError:
        return None
    return (stat.st_dev, stat.st_ino)


def _root_identities(root: Path) -> set:
    """Identities of every file under the root, for hard-link checks."""
    identities = set()
    for absolute, _relative in iter_files(root):
        identity = _identity(absolute)
        if identity is not None:
            identities.add(identity)
    return identities


def validate_destinations(root: Path, destinations: dict[str, Path],
                          annotations_path: Path | None) -> None:
    """Reject any output that could overwrite artwork, another output, or
    the annotations input. Called before scanning and before any write, so
    a bad destination never leaves a half-written pair behind.

    Rejected: destinations inside the root (including through symlinks),
    destinations that are the same file as each other or as the
    annotations input (including existing hard links), destinations that
    are hard links to a file inside the root, existing directories, and
    missing destination directories. An existing regular file outside the
    root that aliases nothing protected may be overwritten; that is normal
    rerun behavior.
    """
    root_real = root.resolve()
    resolved: dict[str, Path] = {}
    identities: dict[str, tuple | None] = {}
    for label, path in destinations.items():
        target = path.resolve()
        resolved[label] = target
        identities[label] = _identity(path)
        if target == root_real or root_real in target.parents:
            raise ScanInputError(
                f"{label} destination {path} is inside the scanned "
                "artwork root; refusing to write into the vault"
            )
        if path.exists() and path.is_dir():
            raise ScanInputError(
                f"{label} destination {path} is an existing directory"
            )
        parent = target.parent
        if not parent.exists() or not parent.is_dir():
            raise ScanInputError(
                f"{label} destination directory does not exist: {parent}"
            )
    labels = list(resolved)
    for i, first in enumerate(labels):
        for second in labels[i + 1:]:
            if resolved[first] == resolved[second] or (
                identities[first] is not None
                and identities[first] == identities[second]
            ):
                raise ScanInputError(
                    f"{first} and {second} destinations are the same "
                    f"file ({resolved[first]}); refusing to overwrite"
                )
    if annotations_path is not None:
        annotations_real = annotations_path.resolve()
        annotations_identity = _identity(annotations_path)
        for label in labels:
            if resolved[label] == annotations_real or (
                identities[label] is not None
                and identities[label] == annotations_identity
            ):
                raise ScanInputError(
                    f"{label} destination would overwrite the annotations "
                    f"input {annotations_path}; refusing"
                )
    root_identities = _root_identities(root)
    for label in labels:
        if identities[label] is not None \
                and identities[label] in root_identities:
            raise ScanInputError(
                f"{label} destination is a hard link to a file inside "
                "the scanned artwork root; refusing to overwrite artwork"
            )


def _stage(payload: dict, destination: Path) -> Path:
    """Write payload to a temp file beside its destination; return its path.

    Staging in the destination directory keeps the final os.replace on one
    filesystem, so publication is an atomic rename per file.
    """
    text = json.dumps(payload, indent=2, sort_keys=True) + "\n"
    fd, tmp_name = tempfile.mkstemp(
        dir=destination.parent, prefix=".artwork-inventory-", suffix=".tmp"
    )
    tmp_path = Path(tmp_name)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as handle:
            handle.write(text)
            handle.flush()
            os.fsync(handle.fileno())
    except OSError as exc:
        tmp_path.unlink(missing_ok=True)
        raise ScanInputError(
            f"cannot write output {destination}: {exc}"
        ) from exc
    return tmp_path


def publish_outputs(outputs: list[tuple[Path, dict]]) -> None:
    """Publish all outputs, or none of them, on any detected failure.

    Every output is staged to a temp file first, so a staging failure
    (unwritable directory, full disk) touches no destination. Publication
    then renames each staged file into place; if a rename fails partway,
    already-published destinations are rolled back to their previous
    contents (or removed if they did not exist). The one residual risk is
    a process crash between renames, which no multi-file scheme can make
    atomic; that window is two renames wide and leaves at most one output
    newer than the other, never a truncated file.
    """
    staged: list[tuple[Path, Path]] = []  # (destination, temp path)
    try:
        for destination, payload in outputs:
            staged.append((destination, _stage(payload, destination)))
    except ScanInputError:
        for _destination, tmp_path in staged:
            tmp_path.unlink(missing_ok=True)
        raise

    backups: dict[Path, bytes | None] = {}
    published: list[Path] = []
    try:
        for destination, tmp_path in staged:
            backups[destination] = (
                destination.read_bytes() if destination.exists() else None
            )
            os.replace(tmp_path, destination)
            published.append(destination)
    except OSError as exc:
        for destination in published:
            previous = backups[destination]
            try:
                if previous is None:
                    destination.unlink(missing_ok=True)
                else:
                    destination.write_bytes(previous)
            except OSError:
                pass  # best-effort rollback; original error still reported
        raise ScanInputError(
            f"cannot publish output {destination}: {exc}; "
            "previously published outputs were rolled back"
        ) from exc
    finally:
        for _destination, tmp_path in staged:
            tmp_path.unlink(missing_ok=True)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        prog=TOOL_NAME,
        description="Inventory a local artwork directory into a manifest "
                    "and findings report. Local only, no network.",
    )
    sub = parser.add_subparsers(dest="command", required=True)
    scan_parser = sub.add_parser("scan", help="scan a local directory")
    scan_parser.add_argument("root", type=Path,
                             help="local directory containing exported artwork")
    scan_parser.add_argument("--out", type=Path, required=True,
                             help="manifest JSON destination (outside the "
                                  "scan root)")
    scan_parser.add_argument("--report", type=Path, default=None,
                             help="optional findings report JSON destination")
    scan_parser.add_argument("--annotations", type=Path, default=None,
                             help="optional reviewer annotations JSON")
    args = parser.parse_args(argv)

    try:
        if not args.root.exists():
            raise ScanInputError(f"scan root does not exist: {args.root}")
        if not args.root.is_dir():
            raise ScanInputError(
                f"scan root is not a directory: {args.root}")
        destinations = {"manifest": args.out}
        if args.report is not None:
            destinations["report"] = args.report
        # Validate every destination before reading annotations, scanning,
        # or writing anything.
        validate_destinations(args.root, destinations, args.annotations)
        annotations = load_annotations(args.annotations)
        manifest, report = scan(args.root, annotations)
        outputs = [(args.out, manifest)]
        if args.report is not None:
            outputs.append((args.report, report))
        publish_outputs(outputs)
    except ScanInputError as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 2

    summary = report["summary"]
    print(
        f"scanned {summary['assets']} assets, {summary['errors']} errors, "
        f"{summary['duplicate_groups']} duplicate groups, "
        f"{summary['unassigned_roles']} unassigned roles"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
