#!/usr/bin/env bash
# Daily logical PostgreSQL backup for the BeerPassport Lightsail host.
# Install root-owned at /opt/beerpassport-admin/backup-postgres.sh.
set -Eeuo pipefail
umask 077

[ "$(id -u)" -eq 0 ] || { echo "ERROR: backup must run as root" >&2; exit 1; }

CONFIG_FILE="${BP_BACKUP_ENV_FILE:-/etc/beerpassport/backup.env}"
[ -f "$CONFIG_FILE" ] && [ ! -L "$CONFIG_FILE" ] || { echo "ERROR: backup config is missing" >&2; exit 1; }
[ "$(stat -c '%u:%a' "$CONFIG_FILE")" = "0:600" ] || { echo "ERROR: backup config must be root owned, mode 600" >&2; exit 1; }
# This root-owned file contains configuration only; AWS credentials stay in the SSM agent file.
. "$CONFIG_FILE"

REGION="${BP_BACKUP_REGION:-us-east-1}"
BUCKET="${BP_BACKUP_BUCKET:?Set BP_BACKUP_BUCKET to the approved backup bucket}"
INSTANCE_NAME="${BP_BACKUP_INSTANCE_NAME:-beerpassport-prod}"
DB_CONTAINER="${BP_BACKUP_DB_CONTAINER:-beerpassport-postgres-1}"
DB_NAME="${BP_BACKUP_DB_NAME:-beerpassport}"
DB_USER="${BP_BACKUP_DB_USER:-postgres}"
AWS_CLI_IMAGE="${BP_BACKUP_AWS_CLI_IMAGE:-public.ecr.aws/aws-cli/aws-cli:2.39.6}"
AWS_CREDENTIALS_DIR="${BP_BACKUP_AWS_CREDENTIALS_DIR:-/root/.aws}"
LOCK_FILE="${BP_BACKUP_LOCK_FILE:-/run/lock/beerpassport-db-backup.lock}"

fail() {
  echo "ERROR: $*" >&2
  exit 1
}

command -v docker >/dev/null 2>&1 || fail "docker is required"
command -v flock >/dev/null 2>&1 || fail "flock is required"
[ -d "$AWS_CREDENTIALS_DIR" ] || fail "SSM agent AWS credentials directory is unavailable"
[ -r "$AWS_CREDENTIALS_DIR/credentials" ] || fail "SSM agent AWS credentials are unavailable"
docker container inspect "$DB_CONTAINER" >/dev/null 2>&1 || fail "PostgreSQL container is not running"

exec 9>"$LOCK_FILE"
flock -n 9 || { echo "A database backup is already running"; exit 0; }

aws_cli() {
  docker run --rm -i \
    --volume "$AWS_CREDENTIALS_DIR:/root/.aws:ro" \
    --env AWS_SHARED_CREDENTIALS_FILE=/root/.aws/credentials \
    --env AWS_REGION="$REGION" \
    --env AWS_DEFAULT_REGION="$REGION" \
    "$AWS_CLI_IMAGE" --no-cli-pager "$@"
}

backup_time="$(date -u '+%Y%m%dT%H%M%SZ')"
daily_key="daily/${backup_time}.dump"
month_key="monthly/$(date -u '+%Y-%m').dump"
stderr_file="$(mktemp)"
chmod 600 "$stderr_file"
trap 'rm -f "$stderr_file"' EXIT

upload_dump() {
  local key="$1"
  : > "$stderr_file"
  if ! docker exec "$DB_CONTAINER" pg_dump \
      --username="$DB_USER" \
      --dbname="$DB_NAME" \
      --format=custom \
      --no-password \
      2>"$stderr_file" |
      aws_cli s3 cp - "s3://${BUCKET}/${key}" \
        --region "$REGION" \
        --sse AES256 \
        --checksum-algorithm SHA256 \
        --content-type application/octet-stream \
        --only-show-errors; then
    echo "ERROR: PostgreSQL dump upload failed for ${key}" >&2
    if [ -s "$stderr_file" ]; then
      sed -E 's/(password|token|secret)[^[:space:]]*/[redacted]/Ig' "$stderr_file" >&2 || true
    fi
    return 1
  fi
}

upload_dump "$daily_key"

# Store one additional monthly recovery point on the first successful run
# of each month. Bucket lifecycle rules retain these for 365 days.
if [ "$(date -u '+%d')" = "01" ]; then
  upload_dump "$month_key"
fi

metric_data="{\"MetricName\":\"BackupSuccess\",\"Dimensions\":[{\"Name\":\"InstanceName\",\"Value\":\"${INSTANCE_NAME}\"}],\"Unit\":\"Count\",\"Value\":1}"
aws_cli cloudwatch put-metric-data \
  --namespace BeerPassport/Backups \
  --metric-data "$metric_data"

echo "Database backup uploaded and success metric recorded: s3://${BUCKET}/${daily_key}"
