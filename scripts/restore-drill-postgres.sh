#!/usr/bin/env bash
# Isolated restore drill. Run from an operator workstation with Docker and AWS CLI.
# Usage: restore-drill-postgres.sh <daily-or-monthly-key> <postgres-image>
set -Eeuo pipefail

BUCKET="\${BP_BACKUP_BUCKET:?Set BP_BACKUP_BUCKET to the backup bucket}"
REGION="\${BP_BACKUP_REGION:-us-east-1}"
AWS_PROFILE="\${AWS_PROFILE:-beerpassport-admin}"

if [ "$#" -ne 2 ]; then
  echo "Usage: $0 <daily/YYYYMMDDTHHMMSSZ.dump|monthly/YYYY-MM.dump> <postgres-image>" >&2
  exit 64
fi
KEY="$1"
POSTGRES_IMAGE="$2"

[[ "$KEY" =~ ^(daily/[0-9]{8}T[0-9]{6}Z|monthly/[0-9]{4}-[0-9]{2})\.dump$ ]] || {
  echo "ERROR: backup key must use the reviewed daily or monthly format" >&2
  exit 64
}
[[ "$POSTGRES_IMAGE" =~ ^postgres:[0-9]+(-alpine)?$ ]] || {
  echo "ERROR: supply the matching PostgreSQL major-version image (for example postgres:16-alpine)" >&2
  exit 64
}

command -v aws >/dev/null 2>&1 || { echo "ERROR: AWS CLI is required" >&2; exit 1; }
command -v docker >/dev/null 2>&1 || { echo "ERROR: Docker is required" >&2; exit 1; }

TEST_CONTAINER="beerpassport-restore-drill-$$"
cleanup() {
  docker rm -f "$TEST_CONTAINER" >/dev/null 2>&1 || true
}
trap cleanup EXIT

# No host port, persistent volume, or network connection is exposed.
docker run -d --rm \
  --name "$TEST_CONTAINER" \
  --network none \
  --env POSTGRES_PASSWORD=disposable-restore-drill \
  --env POSTGRES_DB=restore_test \
  "$POSTGRES_IMAGE" >/dev/null

ready=0
for attempt in $(seq 1 60); do
  if docker exec "$TEST_CONTAINER" pg_isready -U postgres -d restore_test >/dev/null 2>&1; then
    ready=1
    break
  fi
  sleep 1
done
[ "$ready" -eq 1 ] || { echo "ERROR: disposable PostgreSQL did not become ready" >&2; exit 1; }

aws s3 cp "s3://$BUCKET/$KEY" - \
  --profile "$AWS_PROFILE" \
  --region "$REGION" \
  --only-show-errors |
  docker exec -i "$TEST_CONTAINER" pg_restore \
    --username=postgres \
    --dbname=restore_test \
    --no-owner \
    --no-acl \
    --exit-on-error

table_count="$(docker exec "$TEST_CONTAINER" psql -X -U postgres -d restore_test -At \
  -c "SELECT count(*) FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE'")"
migration_count="$(docker exec "$TEST_CONTAINER" psql -X -U postgres -d restore_test -At \
  -c 'SELECT count(*) FROM public."_prisma_migrations"')"
[[ "$table_count" =~ ^[0-9]+$ && "$table_count" -gt 0 ]] || {
  echo "ERROR: restore contained no public tables" >&2
  exit 1
}
[[ "$migration_count" =~ ^[0-9]+$ && "$migration_count" -gt 0 ]] || {
  echo "ERROR: restore contained no Prisma migration history" >&2
  exit 1
}

echo "Restore drill passed for s3://$BUCKET/$KEY"
echo "Public table count: $table_count; Prisma migration records: $migration_count"
