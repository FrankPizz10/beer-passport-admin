import copy, hashlib, json, subprocess, sys, unittest
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import policy_prep as pp

MAPPING = json.loads((Path(__file__).resolve().parents[1] / "first-wave-mapping.json").read_text())

class PolicyPrepTests(unittest.TestCase):
    def test_first_wave_prepares_17_deterministic(self):
        r1, d1, l1 = pp.prepare(copy.deepcopy(MAPPING))
        r2, d2, l2 = pp.prepare(copy.deepcopy(MAPPING))
        self.assertEqual((r1, d1, l1), (r2, d2, l2))
        self.assertEqual(len(l1), 17)
        self.assertEqual(hashlib.sha256(r1.encode()).hexdigest(), d1)

    def test_digest_matches_node_json_stringify(self):
        try:
            out = subprocess.run(["node", "-e",
                "const c=require('crypto');let s='';process.stdin.on('data',d=>s+=d)"
                ".on('end',()=>{for(const doc of JSON.parse(s))"
                "console.log(c.createHash('sha256').update(JSON.stringify(doc)).digest('hex'))})"],
                input=json.dumps(MAPPING), capture_output=True, text=True, timeout=30)
        except FileNotFoundError:
            self.skipTest("node unavailable")
        self.assertEqual(out.returncode, 0, out.stderr)
        node_digests = out.stdout.split()
        ours = [pp.digest(d) for d in sorted(MAPPING, key=lambda d: d["artwork"]["identity"])]
        # mapping file is already identity-sorted except hero/visa after avatars
        by_id = {d["artwork"]["identity"]: pp.digest(d) for d in MAPPING}
        self.assertEqual(node_digests, [by_id[d["artwork"]["identity"]] for d in MAPPING])

    def test_rejects_invalid(self):
        for mutate in (
            lambda d: d["artwork"].update(role="bogus"),
            lambda d: d["artwork"]["variants"].pop("night"),
            lambda d: d["artwork"]["variants"]["day"].update(sha256="xyz"),
            lambda d: d["slots"]["avatar.profile"].update(role="icon"),
            lambda d: d["artwork"].update(identity="AV-99"),
            lambda d: d["artwork"]["variants"]["day"].update(slot="global.stamp.generic"),
        ):
            doc = copy.deepcopy(MAPPING[0]); mutate(doc)
            with self.assertRaises(pp.PolicyError):
                pp.validate(doc)

    def test_duplicate_identity_rejected(self):
        with self.assertRaises(pp.PolicyError):
            pp.prepare([copy.deepcopy(MAPPING[0])] * 2)

class ReviewCorrectionTests(unittest.TestCase):
    def test_hero_scene_and_assignments(self):
        hero = [d for d in MAPPING if d["artwork"]["identity"]=="HERO-01"][0]
        self.assertEqual(hero["artwork"]["role"], "scene")
        self.assertEqual(hero["slots"]["home.hero"]["role"], "scene")
        a = json.loads((Path(__file__).resolve().parents[1]/"first-wave-assignments.json").read_text())
        by = {x["identity"]: x for x in a["assignments"]}
        self.assertEqual(by["VISA-01"]["assignment_target"], "global.stamp.generic")
        self.assertEqual(by["VISA-01"]["derivative_slot"], "stamp.generic")
        self.assertIsNone(by["VISA-02"]["assignment_target"])
        self.assertIsNone(by["VISA-03"]["assignment_target"])

    def test_verify_sources_synthetic_and_fail_closed(self):
        import tempfile, os
        doc = copy.deepcopy(MAPPING[0])
        with tempfile.TemporaryDirectory() as td:
            assets=[]
            for variant, rule in doc["artwork"]["variants"].items():
                data = f"master-{variant}".encode()
                h = hashlib.sha256(data).hexdigest(); rule["sha256"]=h
                Path(td, f"{variant}.png").write_bytes(data)
                assets.append({"sha256":h,"asset_id":f"sha256:{h}","relative_path":f"{variant}.png","file_name":f"{variant}.png",
                  "byte_size":len(data),"kind":"individual","status":"approved",
                  "candidate_role":"avatar","variant_theme":variant,"proposed_slot":"avatar.profile",
                  "rights_status":"owned","provenance":{"source_id":rule["sourceId"],
                  "source_url":doc["artwork"]["provenance"]["sourceUrl"]}})
            manifest={"schema_version":1,"errors":[],"assets":assets}
            self.assertEqual(pp.verify_sources([doc], manifest, td), 2)
            bad=copy.deepcopy(manifest); bad["assets"][0]["provenance"]["source_id"]="drive:wrong"
            with self.assertRaises(pp.PolicyError): pp.verify_sources([doc], bad, td)
            Path(td,"day.png").write_bytes(b"changed!")
            with self.assertRaises(pp.PolicyError): pp.verify_sources([doc], manifest, td)

    def test_server_slot_shapes_and_role_binding(self):
        doc = copy.deepcopy(next(d for d in MAPPING if d["artwork"]["identity"] == "VISA-01"))
        slot = doc["slots"].pop("stamp.generic")
        doc["slots"]["global.stamp.generic"] = slot
        for rule in doc["artwork"]["variants"].values():
            rule["slot"] = "global.stamp.generic"
        with self.assertRaises(pp.PolicyError): pp.validate(doc)
        doc["slots"] = {"stamp.generic": slot}
        for rule in doc["artwork"]["variants"].values():
            rule["slot"] = "stamp.generic"
        self.assertIs(pp.validate(doc), doc)
        slot["role"] = "scene"
        with self.assertRaises(pp.PolicyError): pp.validate(doc)
        slot["role"] = "collection_stamp"
        doc["slots"]["global.stamp.generic.extra"] = slot
        for rule in doc["artwork"]["variants"].values():
            rule["slot"] = "global.stamp.generic.extra"
        with self.assertRaises(pp.PolicyError): pp.validate(doc)

    def test_rejects_incompatible_assignment_mappings(self):
        path = Path(__file__).resolve().parents[1] / "first-wave-assignments.json"
        assignments = json.loads(path.read_text())
        pp.validate_assignments(MAPPING, assignments)
        for identity, changes in (
            ("HERO-01", {"role": "screen_art"}),
            ("VISA-01", {"assignment_target": "global.scene.default"}),
            ("VISA-02", {"assignment_target": "collection:123"}),
            ("AV-01", {"assignment_target": "avatar:AV-14"}),
            ("AV-01", {"derivative_slot": "avatar.unknown"}),
        ):
            bad = copy.deepcopy(assignments)
            next(a for a in bad["assignments"] if a["identity"] == identity).update(changes)
            with self.assertRaises(pp.PolicyError): pp.validate_assignments(MAPPING, bad)

if __name__ == "__main__":
    unittest.main()
