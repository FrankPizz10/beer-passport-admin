#!/bin/sh
# Disposable PostgreSQL integration suite for discovery matching, duplicate
# decisions, image review, and reviewed manifest import. No AWS credentials,
# production databases, persistent Docker volumes, or host services are used.
set -eu

REPO_DIR="$(cd "$(dirname "$0")/../.." && pwd)"
SERVER_DIR="$REPO_DIR/server"
container="bp-discovery-review-$$"
scratch="$(mktemp -d)"
database="discovery_review"
password="disposable-test"

cleanup() {
  docker rm -f "$container" >/dev/null 2>&1 || true
  rm -rf "$scratch"
}
trap cleanup EXIT HUP INT TERM

docker run -d --rm --name "$container" \
  -e POSTGRES_PASSWORD="$password" \
  -p 127.0.0.1::5432 postgres:16-alpine >/dev/null

attempt=0
until docker exec "$container" pg_isready -h 127.0.0.1 -U postgres >/dev/null 2>&1; do
  attempt=$((attempt + 1))
  [ "$attempt" -lt 60 ] || { echo 'Disposable PostgreSQL did not start' >&2; exit 1; }
  sleep 1
done

port="$(docker port "$container" 5432/tcp | awk -F: 'NR == 1 {print $NF}')"
[ -n "$port" ] || { echo 'No disposable PostgreSQL port' >&2; exit 1; }
export DATABASE_URL="postgresql://postgres:$password@127.0.0.1:$port/$database?schema=public"
export DISCOVERY_TEST_OWNER_URL="$DATABASE_URL"
export DATABASE_URL_ADMIN_LOADER="$DATABASE_URL"
export MANIFEST_EXPORT_DIR="$scratch/exports"
export REVIEW_TEST_SEED_COUNT=25
mkdir -p "$MANIFEST_EXPORT_DIR"

docker exec "$container" createdb -U postgres "$database"

echo "== Build disposable schema from the reviewed Prisma model =="
(cd "$SERVER_DIR" && npx prisma migrate diff \
  --from-empty \
  --to-schema-datamodel prisma/schema.prisma \
  --script > "$scratch/schema.sql")
docker exec -i "$container" psql -X -U postgres -d "$database" -v ON_ERROR_STOP=1 < "$scratch/schema.sql"

echo "== Provision the read-only viewer role =="
docker exec -i "$container" psql -X -U postgres -d "$database" \
  -v ON_ERROR_STOP=1 -v viewer_password=viewer-test \
  < "$SERVER_DIR/db/readonly-role.sql"
export DATABASE_URL="postgresql://beerpassport_admin_viewer:viewer-test@127.0.0.1:$port/$database?schema=public"
export RUN_DB_TESTS=1

echo "== Discovery matching, duplicate decisions, image review, and manifest import =="
(cd "$SERVER_DIR" && npx jest --runInBand \
  test/discoveryMatch.integration.test.ts \
  test/discoveryDecisions.integration.test.ts \
  test/discoveryImages.integration.test.ts \
  test/discoveryManifests.integration.test.ts)

echo 'PASS: disposable discovery review and import integration suite'
