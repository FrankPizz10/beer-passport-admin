"""Exercise the host's read-only ledger query in a disposable PostgreSQL service."""
import importlib.util
import json
import os
from pathlib import Path
import subprocess

container = os.environ.get("BP_TEST_POSTGRES_CONTAINER", "")
if not container or not all(c in "0123456789abcdef" for c in container):
    raise SystemExit("A disposable CI PostgreSQL container ID is required")
spec = importlib.util.spec_from_file_location("host", Path(__file__).with_name("coordinate-host.py"))
host = importlib.util.module_from_spec(spec)
spec.loader.exec_module(host)
first = {"name": "20261027000001_init", "checksum": "a" * 64}
sql = """
BEGIN;
CREATE TEMP TABLE _prisma_migrations (
  id text, migration_name text, checksum text, started_at timestamp,
  finished_at timestamp, rolled_back_at timestamp
);
INSERT INTO _prisma_migrations VALUES
 ('1', '20261027000001_init', repeat('b',64), '2026-01-01 00:00:00', NULL, '2026-01-01 00:00:01'),
 ('2', '20261027000001_init', repeat('a',64), '2026-01-01 00:00:02', '2026-01-01 00:00:03', NULL);
""" + host.LEDGER_QUERY + """
INSERT INTO _prisma_migrations VALUES
 ('3', '20261027000001_init', repeat('a',64), '2026-01-01 00:00:04', NULL, NULL);
""" + host.LEDGER_QUERY + "\nROLLBACK;\n"
result = subprocess.run(["docker", "exec", "-i", container, "psql", "-X", "-qAt",
                         "-U", "postgres", "-d", "postgres", "-v", "ON_ERROR_STOP=1"],
                        input=sql, text=True, capture_output=True, check=True)
resolved, unresolved = map(json.loads, result.stdout.splitlines())
assert host.validate_ledger(resolved, [first]) == [first]
try:
    host.validate_ledger(unresolved, [first])
except ValueError:
    pass
else:
    raise AssertionError("Unresolved migration was accepted")
print("Resolved and unresolved PostgreSQL ledger attempts validated")
