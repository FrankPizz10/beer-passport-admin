#!/bin/sh
# Only the newly created disposable container is modified.
set -eu
container=""
cleanup() { [ -z "$container" ] || docker rm -f "$container" >/dev/null 2>&1 || true; }
trap cleanup EXIT
trap 'exit 1' HUP INT TERM
container=$(docker run -d --rm -e POSTGRES_PASSWORD=disposable-test \
  -p 127.0.0.1::5432 postgres:16-alpine)
attempt=0
until docker exec "$container" pg_isready -h 127.0.0.1 -U postgres >/dev/null 2>&1; do
  attempt=$((attempt + 1)); [ "$attempt" -lt 60 ] || { echo 'Postgres did not start' >&2; exit 1; }
  sleep 1
done
port=$(docker port "$container" 5432/tcp | awk -F: 'NR == 1 {print $NF}')
[ -n "$port" ] || exit 1
export DATABASE_URL="postgresql://postgres:disposable-test@127.0.0.1:$port/postgres"
(cd server && ./node_modules/.bin/prisma db push)
# Apply the existing role bootstraps only inside this disposable container.
docker exec -i "$container" psql -X -U postgres -d postgres -v ON_ERROR_STOP=1 \
  -v viewer_password=viewer-test < server/db/readonly-role.sql >/dev/null
docker exec -i "$container" psql -X -U postgres -d postgres -v ON_ERROR_STOP=1 \
  -v approver_password=approver-test < server/db/approval-role.sql >/dev/null
export PRISMA_COMPAT_TEST_URL="$DATABASE_URL"
export DATABASE_URL="postgresql://beerpassport_admin_viewer:viewer-test@127.0.0.1:$port/postgres"
export DATABASE_URL_WRITE="postgresql://beerpassport_admin_approver:approver-test@127.0.0.1:$port/postgres"
RUN_PRISMA_COMPAT_DB_TESTS=1 \
  npm --prefix server test -- --runInBand test/prismaCompatibility.integration.test.ts
