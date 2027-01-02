#!/usr/bin/env bash
# Disposable local PostgreSQL only. No production credentials or AWS access.
set -euo pipefail
server_dir="$(cd "$(dirname "$0")/.." && pwd)"
scratch="$(mktemp -d "${TMPDIR:-/tmp}/bp-review-test.XXXXXX")"
source_file="$scratch/staged.json"
container=""
cleanup() { [ -z "$container" ] || docker rm -f "$container" >/dev/null 2>&1 || true; rm -rf "$scratch"; }
trap cleanup EXIT
trap 'exit 1' HUP INT TERM
# Synthetic fixture only. No personal input files or remote database.
node - "$source_file" <<'NODE'
const fs = require('node:fs');
const records = Array.from({ length: 100 }, (_, i) => ({
  name: `Fixture Beer ${i}`, brewery_name: 'Fixture Brewery',
  style: 'Fixture IPA', abv: 6, ibu: 40, description: 'Synthetic fixture',
  source: 'fixture', source_record_id: String(i),
  source_url: `https://example.com/fixture/${i}`,
  image_url: 'https://example.com/fixture.png',
  image_status_normalized: 'verified', image_verified: true,
}));
fs.writeFileSync(process.argv[2], JSON.stringify(records));
NODE
container=$(docker run -d --rm --network bridge -e POSTGRES_PASSWORD=disposable-test \
  -e POSTGRES_DB=discovery_test -p 127.0.0.1::5432 postgres:16)
for _ in $(seq 1 60); do
  if docker exec "$container" pg_isready -U postgres -d discovery_test >/dev/null 2>&1; then break; fi
  sleep 1
done
docker exec "$container" pg_isready -U postgres -d discovery_test >/dev/null
port="$(docker port "$container" 5432/tcp | awk -F: 'NR==1 {print $NF}')"
[[ "$port" =~ ^[0-9]+$ ]]
export DATABASE_URL="postgresql://postgres:disposable-test@127.0.0.1:${port}/discovery_test"
export DATABASE_URL_ADMIN_LOADER="$DATABASE_URL"
export DISCOVERY_TEST_OWNER_URL="$DATABASE_URL"
cd "$server_dir"
# Build a disposable model fixture. Server alone executes migrations.
node scripts/verify-prisma-schema.cjs
./node_modules/.bin/prisma db push
npm run prisma:generate
docker exec -i "$container" psql -U postgres -d discovery_test -v ON_ERROR_STOP=1 \
  -v viewer_password=viewer-test < db/readonly-role.sql
docker exec -i "$container" psql -U postgres -d discovery_test -v ON_ERROR_STOP=1 \
  -v reviewer_password=reviewer-test < db/discovery-reviewer-role.sql
docker exec -i "$container" psql -U postgres -d discovery_test -v ON_ERROR_STOP=1 \
  -c 'SET SESSION AUTHORIZATION beerpassport_admin_viewer' -f - < db/verify-readonly-role.sql
docker exec -i "$container" psql -U postgres -d discovery_test -v ON_ERROR_STOP=1 \
  -c 'SET SESSION AUTHORIZATION beerpassport_discovery_reviewer' -f - < db/verify-discovery-reviewer.sql
docker exec -i "$container" psql -U postgres -d discovery_test -v ON_ERROR_STOP=1 \
  -v viewer_password=viewer-test < db/readonly-role.sql
docker exec -i "$container" psql -U postgres -d discovery_test -v ON_ERROR_STOP=1 \
  -v reviewer_password=reviewer-test < db/discovery-reviewer-role.sql
docker exec -i "$container" psql -U postgres -d discovery_test -v ON_ERROR_STOP=1 \
  -c 'SET SESSION AUTHORIZATION beerpassport_admin_viewer' -f - < db/verify-readonly-role.sql
docker exec -i "$container" psql -U postgres -d discovery_test -v ON_ERROR_STOP=1 \
  -c 'SET SESSION AUTHORIZATION beerpassport_discovery_reviewer' -f - < db/verify-discovery-reviewer.sql
docker exec -i "$container" psql -U postgres -d discovery_test -v ON_ERROR_STOP=1 \
  -c "INSERT INTO users (uid, age, email, user_name) VALUES ('integration-admin', 30, 'integration-admin@example.com', 'Integration Admin'), ('integration-frank', 30, 'integration-frank@example.com', 'Integration Frank');"
./node_modules/.bin/ts-node --transpile-only scripts/build-discovery-bundle.ts \
  --in "$source_file" --slug manifest-seed-25 --source openfoodfacts \
  --title 'Manifest rehearsal seed' --out "$scratch/bundles" --limit 100
./node_modules/.bin/ts-node --transpile-only scripts/ingest-discovery-bundle.ts "$scratch/bundles/manifest-seed-25"
export DATABASE_URL="postgresql://beerpassport_admin_viewer:viewer-test@127.0.0.1:${port}/discovery_test"
export DATABASE_URL_DISCOVERY_WRITE="postgresql://beerpassport_discovery_reviewer:reviewer-test@127.0.0.1:${port}/discovery_test"
export MANIFEST_EXPORT_DIR="$scratch/export"
mkdir -p "$MANIFEST_EXPORT_DIR"
RUN_DB_TESTS=1 REVIEW_TEST_SEED_COUNT=100 ./node_modules/.bin/jest test/discoveryManifests.integration.test.ts --runInBand
