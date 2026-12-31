#!/bin/sh
# All connections below target a newly created, disposable container.
set -eu
container="bp-agent-snapshot-test-$$"
cleanup() { docker rm -f "$container" >/dev/null 2>&1 || true; }
trap cleanup EXIT HUP INT TERM
docker run -d --rm --name "$container" -e POSTGRES_PASSWORD=disposable-test -p 127.0.0.1::5432 postgres:16-alpine >/dev/null
attempt=0
until docker exec "$container" pg_isready -h 127.0.0.1 -U postgres >/dev/null 2>&1; do
  attempt=$((attempt + 1)); [ "$attempt" -lt 30 ] || { echo 'Postgres did not start' >&2; exit 1; }
  sleep 1
done
port=$(docker port "$container" 5432/tcp | awk -F: 'NR == 1 {print $NF}')
[ -n "$port" ] || exit 1
owner="postgresql://postgres:disposable-test@127.0.0.1:$port/postgres"
reader="postgresql://beerpassport_agent_reader:disposable-test@127.0.0.1:$port/postgres"
# Schema is applied only to the new container, without modifying generated clients.
DATABASE_URL="$owner" server/node_modules/.bin/prisma db push --schema server/prisma/schema.prisma --skip-generate >/dev/null
psql() { docker exec -i "$container" psql -X -U postgres -d postgres -v ON_ERROR_STOP=1 "$@"; }
psql -q < server/test/fixtures/agent-snapshot/seed.sql
# The bootstrap includes the view with a relative psql include.
docker cp server/db/agent-reader-role.sql "$container:/tmp/agent-reader-role.sql"
docker cp server/db/agent-catalog-artwork-view.sql "$container:/tmp/agent-catalog-artwork-view.sql"
psql -q -f /tmp/agent-reader-role.sql
# Replacing the view must preserve the existing reader's SELECT grant.
psql -q -f /tmp/agent-catalog-artwork-view.sql
psql -q -c "ALTER ROLE beerpassport_agent_reader PASSWORD 'disposable-test'"
RUN_AGENT_SNAPSHOT_DB_TESTS=1 AGENT_TEST_OWNER_URL="$owner" AGENT_TEST_READER_URL="$reader" \
  npm --prefix server test -- --runInBand test/agentSnapshot.integration.test.ts
