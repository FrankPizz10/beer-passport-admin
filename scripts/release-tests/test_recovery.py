"""Fault injection against the real host executor. No Docker or network access."""
import copy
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
FIRST = {"name": "20261027000001_init", "checksum": H}
NEXT = {"name": "20261229000001_next", "checksum": "b" * 64}


def identity(n):
    return {"sha": n * 40, "digest": "sha256:" + n * 64}


def plan():
    return {"version": 1, "mode": "full", "direction": "forward", "migrate": True,
            "selected": {"server": True, "admin": True},
            "current": {"server": identity("1"), "admin": identity("2")},
            "target": {"server": identity("3"), "admin": identity("4")},
            "migration": "sha256:" + "5" * 64, "migrationSource": "3" * 40,
            "schema": H, "before": [FIRST], "after": [FIRST, NEXT]}


class Simulation:
    def __init__(self, p, fault):
        self.p = p
        self.fault = fault
        self.images = copy.deepcopy(p["current"])
        self.ledger = copy.deepcopy(p["before"])
        self.events = []

    def event(self, stage):
        self.events.append(stage)
        if stage == self.fault:
            raise RuntimeError("Injected " + stage)

    def run(self, args, data=None):
        p = self.p
        name = Path(args[0]).name
        if name == "migrate-api.sh":
            # An interrupted migration leaves an unresolved attempt.
            if self.fault == "migration-unknown":
                self.events.append("migration-unknown")
                self.ledger.append({**NEXT, "unresolved": True})
                raise RuntimeError("Unknown migration outcome")
            self.event("migration")
            self.ledger = copy.deepcopy(p["after"])
            return ""
        if name == "apply-server-runtime-role.sh":
            self.event("roles")
            return ""
        if name == "check-server-runtime.sh":
            self.event("runtime-check")
            return ""
        if name in ("deploy-server.sh", "deploy-api.sh"):
            api = "server" if name == "deploy-server.sh" else "admin"
            self.event("deploy-" + api)
            self.images[api] = copy.deepcopy(p["target"][api])
            if self.fault == "unknown-" + api:
                self.events.append(self.fault)
                raise RuntimeError("Command outcome unknown")
            return ""
        if name == "curl":
            self.event("health")
            return "401" if "--write-out" in args else ""
        if name != "docker":
            raise AssertionError(args)
        if args[1:3] == ["exec", "beerpassport-postgres-1"]:
            self.event("ledger")
            return json.dumps([{**{k: v for k, v in e.items() if k != "unresolved"},
                                "started": "2026-12-01T00:00:00",
                                "finished": None if e.get("unresolved") else "2026-12-01T00:00:01",
                                "rolledBack": None} for e in self.ledger])
        if args[1:3] == ["container", "inspect"]:
            api = "server" if args[-1] == "beerpassport-server" else "admin"
            return "true" if args[-2] == "{{.State.Running}}" else host.ref(api, self.images[api]["digest"])
        if args[1:3] == ["image", "inspect"]:
            self.event("image-evidence")
            digest = args[-1].split("@")[1]
            if self.fault == "bad-image":
                return "f" * 40
            if digest == p["migration"]:
                return p["migrationSource"]
            return next(x["sha"] for side in ("current", "target")
                        for x in p[side].values() if x["digest"] == digest)
        if args[1] == "run" and "sha256sum" in args:
            self.event("migration-evidence")
            if self.fault == "bad-schema":
                return "f" * 64
            return "" if "-c" in args else H + "  prisma/schema.prisma"
        if args[1] == "run" and "cat" in args:
            return "\n".join(e["checksum"] + "  prisma/migrations/" + e["name"] + "/migration.sql"
                             for e in p["after"])
        if args[1] == "run":
            self.event("role-verification")
            if self.fault == "db-connection":
                raise RuntimeError("Database connection failed")
        if args[1:3] == ["exec", "beerpassport-admin-api"]:
            self.event("admin-db-verification")
        return ""


class RecoveryTests(unittest.TestCase):
    def execute(self, sim, p):
        with tempfile.TemporaryDirectory() as tmp:
            sql = Path(tmp) / "docs/ci-cd/verify-server-runtime-role.sql"
            sql.parent.mkdir(parents=True)
            sql.write_bytes((ROOT / "docs/ci-cd/verify-server-runtime-role.sql").read_bytes())
            host.execute(p, sim.run, tmp)

    def test_failure_boundaries(self):
        cases = {
            "bad-image": ("image-evidence", False, False, False),
            "bad-schema": ("migration-evidence", False, False, False),
            "migration": ("migration", False, False, False),
            "migration-unknown": ("migration-unknown", False, False, False),
            "roles": ("roles", True, False, False),
            "db-connection": ("role-verification", True, False, False),
            "deploy-server": ("deploy-server", True, True, False),
            "unknown-server": ("unknown-server", True, True, False),
            "deploy-admin": ("deploy-admin", True, True, True),
            "unknown-admin": ("unknown-admin", True, True, True),
            "admin-db-verification": ("admin-db-verification", True, True, True),
            "health": ("health", True, True, True),
        }
        for fault, (last, migrated, server_attempt, admin_attempt) in cases.items():
            with self.subTest(fault=fault):
                p = plan()
                sim = Simulation(p, fault)
                with self.assertRaises((ValueError, RuntimeError)):
                    self.execute(sim, p)
                self.assertEqual(sim.events[-1], last)
                self.assertEqual(sim.ledger == p["after"], migrated)
                self.assertEqual("deploy-server" in sim.events, server_attempt)
                self.assertEqual("deploy-admin" in sim.events, admin_attempt)
                if fault == "deploy-admin":
                    self.assertEqual(sim.images["server"], p["target"]["server"])
                    self.assertEqual(sim.images["admin"], p["current"]["admin"])
                if fault == "migration-unknown":
                    with self.assertRaises(ValueError):
                        host.validate_ledger([{"name": NEXT["name"], "checksum": NEXT["checksum"],
                            "started": "2026-12-01T00:00:00", "finished": None,
                            "rolledBack": None}], [NEXT])
                print(json.dumps({"fault": fault, "lastStage": last,
                                  "images": sim.images, "ledger": sim.ledger}, sort_keys=True))

    def test_rollback_never_migrates_and_failure_stops(self):
        p = plan()
        p.update(direction="rollback", migrate=False)
        p["current"], p["target"] = p["target"], p["current"]
        for fault in (None, "deploy-admin", "health"):
            with self.subTest(fault=fault):
                sim = Simulation(p, fault)
                sim.ledger = copy.deepcopy(p["after"])
                if fault:
                    with self.assertRaises(RuntimeError):
                        self.execute(sim, p)
                else:
                    self.execute(sim, p)
                    self.assertEqual(sim.images, p["target"])
                self.assertNotIn("migration", sim.events)
                self.assertEqual(sim.ledger, p["after"])

    def test_lock_blocks_before_execution(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = tmp + "/lock"
            fd = host.acquire_lock(path)
            try:
                with self.assertRaises(BlockingIOError):
                    host.acquire_lock(path)
            finally:
                os.close(fd)

    def test_uncertain_ledger_and_database_read_stop_before_writes(self):
        p = plan()
        sim = Simulation(p, None)
        sim.ledger.append({**NEXT, "unresolved": True})
        with self.assertRaises(ValueError):
            self.execute(sim, p)
        self.assertEqual(sim.events, ["ledger"])


if __name__ == "__main__":
    unittest.main()
