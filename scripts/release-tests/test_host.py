import copy
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location("host", ROOT / "scripts/coordinate-host.py")
host = importlib.util.module_from_spec(spec)
spec.loader.exec_module(host)
H = "a" * 64
S = "b" * 40
D = "sha256:" + H
FIRST = {"name": "20261027000001_init", "checksum": H}
NEXT = {"name": "20261229000001_artwork_review", "checksum": H}


def fixture():
    return {"version": 1, "mode": "full", "direction": "forward", "migrate": True,
            "selected": {"server": True, "admin": True},
            "current": {a: {"sha": S, "digest": D} for a in ("server", "admin")},
            "target": {a: {"sha": "c" * 40, "digest": "sha256:" + "d" * 64} for a in ("server", "admin")},
            "migration": D, "migrationSource": "c" * 40, "schema": H,
            "before": [FIRST], "after": [FIRST, NEXT]}


class HostTests(unittest.TestCase):
    def test_resolved_and_unresolved_ledger(self):
        def attempt(entry, started, finished=None, rolled=None):
            return {**entry, "started": "2026-12-01T00:00:" + started,
                    "finished": "2026-12-01T00:00:" + finished if finished else None,
                    "rolledBack": "2026-12-01T00:00:" + rolled if rolled else None}
        # A failed attempt can have a different checksum from the applied file.
        historical = attempt({**FIRST, "checksum": "f" * 64}, "00", rolled="01")
        success = attempt(FIRST, "02", finished="03")
        rows = [historical, success]
        original = copy.deepcopy(rows)
        self.assertEqual(host.validate_ledger(rows, [FIRST]), [FIRST])
        self.assertEqual(rows, original)
        for invalid, expected in [
            ([historical], [FIRST]),
            ([attempt(FIRST, "00")], [FIRST]),
            ([success, attempt(FIRST, "04", rolled="05")], [FIRST]),
            ([success, attempt(NEXT, "04", finished="05")], [FIRST]),
            ([success], [FIRST, NEXT]),
            ([attempt({**FIRST, "checksum": "f" * 64}, "00", finished="01")], [FIRST]),
            ([success, success], [FIRST]),
        ]:
            with self.subTest(rows=invalid), self.assertRaises(ValueError):
                host.validate_ledger(invalid, expected)

    def test_lock_contention(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = tmp + "/lock"
            fd = host.acquire_lock(path)
            try:
                with self.assertRaises(BlockingIOError):
                    host.acquire_lock(path)
            finally:
                os.close(fd)
            os.close(host.acquire_lock(path))

    def test_invalid_digest_and_schema_rejected(self):
        for mutate in (lambda p: p.update(migration="latest"),
                       lambda p: p["after"].__setitem__(0, {"name": FIRST["name"], "checksum": "f" * 64}),
                       lambda p: p.update(direction="rollback")):
            p = copy.deepcopy(fixture())
            mutate(p)
            with self.assertRaises(ValueError):
                host.validate(p)

    def exercise(self, failure=None):
        p = fixture()
        state = {"ledger": p["before"], "images": dict(p["current"]), "calls": []}
        with tempfile.TemporaryDirectory() as tmp:
            sql = Path(tmp) / "docs/ci-cd/verify-server-runtime-role.sql"
            sql.parent.mkdir(parents=True)
            sql.write_bytes((ROOT / "docs/ci-cd/verify-server-runtime-role.sql").read_bytes())
            def run(args, data=None):
                state["calls"].append(args)
                if args[0].endswith("migrate-api.sh"):
                    if failure == "migration":
                        raise RuntimeError("migration failed")
                    state["ledger"] = p["after"]
                    return ""
                if args[0].endswith("deploy-server.sh"):
                    state["images"]["server"] = p["target"]["server"]
                    return ""
                if args[0].endswith("deploy-api.sh"):
                    state["images"]["admin"] = p["target"]["admin"]
                    return ""
                if args[0] != "docker":
                    if args[0] == "curl" and "--write-out" in args:
                        return "500" if failure == "health" else "401"
                    return ""
                if args[1:3] == ["exec", "beerpassport-postgres-1"]:
                    return json.dumps([{**entry, "started": "2026-12-01T00:00:00",
                        "finished": "2026-12-01T00:00:01", "rolledBack": None}
                        for entry in state["ledger"]])
                if args[1:3] == ["container", "inspect"]:
                    api = "server" if args[-1] == "beerpassport-server" else "admin"
                    if args[-2] == "{{.State.Running}}":
                        return "true"
                    return host.ref(api, state["images"][api]["digest"])
                if args[1:3] == ["image", "inspect"]:
                    image = args[-1]
                    if image.endswith(D):
                        return S if "migrations" not in image else p["migrationSource"]
                    return "c" * 40
                if args[1] == "run" and "sha256sum" in args:
                    if "-c" in args:
                        return ""
                    return (("f" * 64) if failure == "schema" else H) + "  prisma/schema.prisma"
                if args[1] == "run" and "cat" in args:
                    return "\n".join(x["checksum"] + "  prisma/migrations/" + x["name"] + "/migration.sql"
                                     for x in p["after"])
                return ""
            if failure:
                with self.assertRaises((ValueError, RuntimeError)):
                    host.execute(p, run, tmp)
            else:
                host.execute(p, run, tmp)
            return state["calls"]

    def test_success(self):
        calls = self.exercise()
        names = [Path(c[0]).name for c in calls]
        self.assertEqual(names.count("migrate-api.sh"), 1)
        self.assertLess(names.index("migrate-api.sh"), names.index("deploy-server.sh"))
        self.assertLess(names.index("deploy-server.sh"), names.index("deploy-api.sh"))

    def test_failure_stops(self):
        for failure in ("schema", "migration", "health"):
            with self.subTest(failure=failure):
                names = [Path(c[0]).name for c in self.exercise(failure)]
                if failure == "schema":
                    self.assertNotIn("migrate-api.sh", names)
                if failure in ("schema", "migration"):
                    self.assertNotIn("deploy-server.sh", names)
                    self.assertNotIn("deploy-api.sh", names)
                if failure == "health":
                    self.assertIn("deploy-api.sh", names)


if __name__ == "__main__":
    unittest.main()
