"""Deterministic reviewed-policy preparation (P2).

Converts a reviewed mapping file (identities, roles, variant hashes,
provenance, slots) into the server reviewed-policy registry format:
a JSON array of {artwork: ApprovedArtwork, slots: Record<string, ArtworkSlot>}.
Validation mirrors server src/Artwork/review.ts parseDocument and fails
closed. Digests: registry file SHA-256 of exact bytes; per-document
SHA-256 of UTF-8 JSON.stringify(document) after parsing. Python json with
separators=(',',':') and ensure_ascii=False matches JSON.stringify for the
ASCII/integer/string shapes in this contract; tests pin compatibility
against Node when available. This tool never approves or publishes:
output is a candidate registry for Frank review before P3 ingestion.
"""
from __future__ import annotations
import argparse, hashlib, json, re, sys
from pathlib import Path
from urllib.parse import urlsplit

ROLES = {"scene","glassware","collection_stamp","passport","icon","screen_art","avatar"}
VARIANTS = {"day","night","transparent","other"}
IDENT = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_.:-]*$")
AVATAR = re.compile(r"^AV-(0[1-9]|1[0-3])$")
# Published Server staging accepts up to two derivative slot segments.
# Assignment targets use the separate global role allowlist.
SLOT = re.compile(r"^[a-z][a-z0-9_]*(?:\.[a-z][a-z0-9_]*)?$")
SHA = re.compile(r"^[a-f0-9]{64}$")
GLOBAL_ROLES = {
    "global.stamp.generic": "collection_stamp", "global.scene.default": "scene",
    "global.glassware.default": "glassware", "home.hero": "scene",
    "passport.cover": "passport", "app.icon": "icon", "app.splash": "screen_art",
    "screen.empty_state": "screen_art", "screen.recovery": "screen_art",
}

class PolicyError(Exception): pass

def js_stringify(doc) -> str:
    return json.dumps(doc, separators=(",", ":"), ensure_ascii=False)

def digest(doc) -> str:
    return hashlib.sha256(js_stringify(doc).encode("utf-8")).hexdigest()

def _text(s, maxlen):
    return isinstance(s, str) and 0 < len(s) <= maxlen and s.strip() == s and all(32 <= ord(c) != 127 for c in s)

def validate(doc):
    try:
        a, slots = doc["artwork"], doc["slots"]
    except Exception:
        raise PolicyError("document must have artwork and slots")
    if not _text(a.get("identity"),100) or not IDENT.match(a["identity"]): raise PolicyError("invalid identity")
    if not _text(a.get("title"),255): raise PolicyError("invalid title")
    if a.get("role") not in ROLES: raise PolicyError("invalid role")
    p = a.get("provenance") or {}
    if p.get("kind") not in ("owner_confirmed","licensed") or not _text(p.get("sourceId"),256):
        raise PolicyError("invalid provenance")
    url = p.get("sourceUrl")
    if url is not None:
        try:
            parsed = urlsplit(url) if _text(url, 512) else None
            if not parsed or parsed.scheme != "https" or not parsed.hostname or parsed.username or parsed.password:
                raise ValueError()
            _ = parsed.port
        except (ValueError, TypeError):
            raise PolicyError("invalid provenance URL")
    if a["role"]=="avatar" and not AVATAR.match(a["identity"]): raise PolicyError("avatar identity must be AV-01..AV-13")
    variants = a.get("variants") or {}
    if not variants or len(variants)>4: raise PolicyError("invalid variants")
    if a["role"]=="avatar" and set(variants)!={"day","night"}: raise PolicyError("avatar requires day+night")
    if len(slots)>8: raise PolicyError("too many slots")
    pixels=0
    for name, rule in variants.items():
        slot = slots.get(rule.get("slot")) if isinstance(rule,dict) else None
        if name not in VARIANTS or not slot: raise PolicyError(f"invalid variant {name}")
        if not SHA.match(rule.get("sha256","")): raise PolicyError("invalid variant sha256")
        if not _text(rule.get("sourceId"),256): raise PolicyError("invalid variant sourceId")
        if not _text(rule.get("slot"), 64) or not SLOT.fullmatch(rule["slot"]): raise PolicyError("invalid slot name")
        if slot.get("role")!=a["role"]: raise PolicyError("slot role mismatch")
        w,h = slot.get("width"), slot.get("height")
        if not (type(w) is int and type(h) is int and 1<=w and 1<=h and w*3<=8192 and h*3<=8192):
            raise PolicyError("invalid slot dimensions")
        if slot.get("fit") not in ("contain","cover"): raise PolicyError("invalid fit")
        if a["role"]=="avatar" and (slot["fit"]!="contain" or w!=h): raise PolicyError("avatar slot square contain")
        if slot["fit"]=="cover":
            f=slot.get("focal") or {}
            if not all(type(f.get(k)) in (int,float) and 0<=f[k]<=1 for k in ("x","y")):
                raise PolicyError("cover requires focal")
        pixels += w*h*14
    if pixels>16777216: raise PolicyError("policy exceeds pixel limits")
    return doc

def prepare(mapping):
    docs=[validate(d) for d in mapping]
    ids=[d["artwork"]["identity"] for d in docs]
    if len(ids)!=len(set(ids)): raise PolicyError("duplicate identity")
    docs.sort(key=lambda d:d["artwork"]["identity"])
    registry = json.dumps(docs, indent=2, ensure_ascii=False)+"\n"
    ledger=[{"identity":d["artwork"]["identity"],"role":d["artwork"]["role"],
             "variants":sorted(d["artwork"]["variants"]),"digest":digest(d),
             "slots":sorted(d["slots"])} for d in docs]
    return registry, hashlib.sha256(registry.encode()).hexdigest(), ledger

def validate_assignments(mapping, assignments):
    """Check first-wave intentions against roles and derivative slots."""
    by_id = {d["artwork"]["identity"]: d for d in mapping}
    seen = set()
    for item in assignments["assignments"]:
        identity = item.get("identity")
        if identity not in by_id or identity in seen:
            raise PolicyError("unknown or duplicate assignment identity")
        seen.add(identity)
        doc = by_id[identity]
        role = doc["artwork"]["role"]
        slot = item.get("derivative_slot")
        if item.get("role") != role or slot not in doc["slots"] or any(
            rule["slot"] != slot for rule in doc["artwork"]["variants"].values()
        ):
            raise PolicyError(f"{identity}: assignment role or derivative slot mismatch")
        target = item.get("assignment_target")
        if item.get("status") == "library-only":
            if target is not None: raise PolicyError(f"{identity}: library-only target")
        elif role == "avatar":
            if target != "avatar:" + identity or not AVATAR.fullmatch(identity):
                raise PolicyError(f"{identity}: invalid avatar target")
        elif GLOBAL_ROLES.get(target) != role:
            raise PolicyError(f"{identity}: incompatible global target")
    if seen != set(by_id): raise PolicyError("missing assignment identities")

def main(argv=None):
    ap=argparse.ArgumentParser(description=__doc__)
    ap.add_argument("mapping"); ap.add_argument("--registry-out",required=True); ap.add_argument("--ledger-out"); ap.add_argument("--manifest"); ap.add_argument("--source-dir")
    ap.add_argument("--assignments")
    a=ap.parse_args(argv)
    try:
        mapping = json.loads(Path(a.mapping).read_text())
        if a.assignments:
            validate_assignments(mapping, json.loads(Path(a.assignments).read_text()))
        if bool(a.manifest) != bool(a.source_dir):
            raise PolicyError("--manifest and --source-dir must be used together")
        if a.manifest:
            n = verify_sources(mapping, json.loads(Path(a.manifest).read_text()), a.source_dir)
            print(f"source_masters_verified={n}")
        registry, reg_digest, ledger = prepare(mapping)
    except (PolicyError, json.JSONDecodeError, OSError) as e:
        print(f"policy_prep: {e}", file=sys.stderr); return 2
    Path(a.registry_out).write_text(registry)
    if a.ledger_out: Path(a.ledger_out).write_text(json.dumps(
        {"registry_sha256":reg_digest,"documents":ledger},indent=2)+"\n")
    print(f"documents={len(ledger)} registry_sha256={reg_digest}")
    return 0

def verify_sources(mapping, manifest, source_dir):
    """Bind mapping to scanner manifest v1 + original master bytes. Fail closed."""
    if manifest.get("schema_version") != 1 or manifest.get("errors"):
        raise PolicyError("manifest must be schema v1 with no errors")
    assets = manifest.get("assets") or []
    by_hash = {}
    for a in assets:
        by_hash.setdefault(a.get("sha256"), []).append(a)
    seen = set(); checked = 0
    root = Path(source_dir)
    for doc in mapping:
        validate(doc); art = doc["artwork"]
        for variant, rule in art["variants"].items():
            h = rule["sha256"]
            if h in seen: raise PolicyError(f"duplicate master hash {h}")
            seen.add(h)
            entries = by_hash.get(h) or []
            if len(entries) != 1: raise PolicyError(f"{art['identity']} {variant}: manifest entries={len(entries)}")
            e = entries[0]
            if e.get("kind") != "individual" or e.get("status") != "approved":
                raise PolicyError(f"{art['identity']} {variant}: not approved individual")
            if e.get("candidate_role") != art["role"] or e.get("variant_theme") != variant:
                raise PolicyError(f"{art['identity']} {variant}: role/variant mismatch")
            if e.get("proposed_slot") != rule["slot"]:
                raise PolicyError(f"{art['identity']} {variant}: proposed_slot mismatch")
            prov = e.get("provenance") or {}
            if prov.get("source_id") != rule["sourceId"] or prov.get("source_url") != art["provenance"].get("sourceUrl"):
                raise PolicyError(f"{art['identity']} {variant}: provenance mismatch")
            rights = "owned" if art["provenance"]["kind"] == "owner_confirmed" else "licensed"
            if e.get("rights_status") != rights:
                raise PolicyError(f"{art['identity']} {variant}: rights not cleared")
            rel = e.get("relative_path") or ""
            if not rel or rel.startswith("/") or "\\" in rel or ":" in rel or any(p in ("", ".", "..") for p in rel.split("/")) or any(ord(c)<32 or ord(c)==127 for c in rel):
                raise PolicyError(f"{art['identity']} {variant}: unsafe path")
            path = (root / rel).resolve()
            if not path.is_relative_to(root.resolve()) or e.get("file_name") != path.name:
                raise PolicyError(f"{art['identity']} {variant}: unsafe path or filename")
            data = path.read_bytes()
            if hashlib.sha256(data).hexdigest() != h or len(data) != e.get("byte_size"):
                raise PolicyError(f"{art['identity']} {variant}: master bytes changed")
            checked += 1
    return checked

if __name__ == "__main__":
    raise SystemExit(main())
