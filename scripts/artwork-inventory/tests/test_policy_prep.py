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

if __name__ == "__main__":
    unittest.main()
