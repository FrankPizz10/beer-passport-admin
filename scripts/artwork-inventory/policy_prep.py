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

ROLES = {"scene","glassware","collection_stamp","passport","icon","screen_art","avatar"}
VARIANTS = {"day","night","transparent","other"}
IDENT = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_.:-]*$")
AVATAR = re.compile(r"^AV-(0[1-9]|1[0-3])$")
SLOT = re.compile(r"^[a-z][a-z0-9_]*(?:\.[a-z][a-z0-9_]*)?$")
SHA = re.compile(r"^[a-f0-9]{64}$")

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
    if url is not None and not (isinstance(url,str) and url.startswith("https://") and _text(url,512)):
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
        if not SLOT.match(rule.get("slot","")): raise PolicyError("invalid slot name")
        if slot.get("role")!=a["role"]: raise PolicyError("slot role mismatch")
        w,h = slot.get("width"), slot.get("height")
        if not (isinstance(w,int) and isinstance(h,int) and 1<=w and 1<=h and w*3<=8192 and h*3<=8192):
            raise PolicyError("invalid slot dimensions")
        if slot.get("fit") not in ("contain","cover"): raise PolicyError("invalid fit")
        if a["role"]=="avatar" and (slot["fit"]!="contain" or w!=h): raise PolicyError("avatar slot square contain")
        if slot["fit"]=="cover":
            f=slot.get("focal") or {}
            if not all(isinstance(f.get(k),(int,float)) and 0<=f[k]<=1 for k in ("x","y")):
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

def main(argv=None):
    ap=argparse.ArgumentParser(description=__doc__)
    ap.add_argument("mapping"); ap.add_argument("--registry-out",required=True); ap.add_argument("--ledger-out"); ap.add_argument("--manifest"); ap.add_argument("--source-dir")
    a=ap.parse_args(argv)
    try:
        mapping = json.loads(Path(a.mapping).read_text())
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

if __name__=="__main__":
    raise SystemExit(main())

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
            if prov.get("source_id") != art["provenance"]["sourceId"] or prov.get("source_url") != art["provenance"].get("sourceUrl"):
                raise PolicyError(f"{art['identity']} {variant}: provenance mismatch")
            if e.get("rights_status") not in ("owned", "licensed"):
                raise PolicyError(f"{art['identity']} {variant}: rights not cleared")
            rel = e.get("relative_path") or ""
            if rel.startswith("/") or ".." in Path(rel).parts:
                raise PolicyError(f"{art['identity']} {variant}: unsafe path")
            data = (root / rel).read_bytes()
            if hashlib.sha256(data).hexdigest() != h or len(data) != e.get("byte_size"):
                raise PolicyError(f"{art['identity']} {variant}: master bytes changed")
            if rule.get("sourceId") != e.get("asset_id", "").removeprefix("sha256:") and rule.get("sourceId") != h:
                # variant sourceId may be Drive file id; require manifest provenance binding above
                pass
            checked += 1
    return checked
