#!/bin/sh
# Only a new disposable PostgreSQL 16 container is modified.
set -eu
python3 - <<'PY'
from pathlib import Path
import hashlib,json
root=Path('server/test/fixtures/agent-snapshot/baseline')
manifest=json.loads((root/'sha256.json').read_text())
assert len(manifest)==11
assert {p.name for p in root.iterdir() if p.is_dir()}==set(manifest)
for name, sha in manifest.items():
    assert hashlib.sha256((root/name/'migration.sql').read_bytes()).hexdigest()==sha, name
PY
container="bp-ag1a-catalog-$$"
cleanup() { docker rm -f "$container" >/dev/null 2>&1 || true; }
trap cleanup EXIT HUP INT TERM
docker run -d --rm --name "$container" --tmpfs /var/lib/postgresql/data:rw,size=512m -e POSTGRES_PASSWORD=disposable-test -p 127.0.0.1::5432 postgres:16-alpine >/dev/null
attempt=0
until docker exec "$container" pg_isready -h 127.0.0.1 -U postgres >/dev/null 2>&1; do
  attempt=$((attempt + 1)); [ "$attempt" -lt 30 ] || { echo 'Postgres did not start' >&2; exit 1; }
  sleep 1
done
psql() { docker exec -i "$container" psql -X -U postgres -d postgres -v ON_ERROR_STOP=1 "$@"; }
for migration in server/test/fixtures/agent-snapshot/baseline/*/migration.sql; do
  psql -q < "$migration"
done
psql -q < server/test/fixtures/agent-snapshot/seed.sql
psql -q < server/db/agent-reader-role.sql
psql -q < server/db/agent-reader-audit.sql
# Confirm the audit rejects an accidental grant, then restore the fixture.
psql -q -c "GRANT SELECT ON users TO beerpassport_agent_reader"
if psql -q < server/db/agent-reader-audit.sql >/dev/null 2>&1; then
  echo "Unexpected private grant accepted" >&2; exit 1
fi
psql -q -c "REVOKE SELECT ON users FROM beerpassport_agent_reader"
psql -q -c "ALTER ROLE beerpassport_agent_reader PASSWORD 'disposable-test'"
port=$(docker port "$container" 5432/tcp | awk -F: 'NR == 1 {print $NF}')
[ -n "$port" ] || exit 1
RUN_AGENT_CATALOG_DB_TESTS=1 \
AGENT_TEST_OWNER_URL="postgresql://postgres:disposable-test@127.0.0.1:$port/postgres" \
AGENT_TEST_READER_URL="postgresql://beerpassport_agent_reader:disposable-test@127.0.0.1:$port/postgres" \
  npm --prefix server test -- --runInBand test/agentCatalog.integration.test.ts
echo 'PASS: catalog snapshot on the 11-migration baseline'
