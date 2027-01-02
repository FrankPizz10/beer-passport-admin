#!/usr/bin/env bash
# Apply the pinned least-privilege grants after migrations and verify as the app role.
set -euo pipefail
# Refuse direct invocation outside the coordinated host lock.
source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/require-release-lock.sh"

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROLE_SQL_DIR="${BP_SERVER_ROLE_SQL_DIR:-${SCRIPT_DIR}/docs/ci-cd}"
MIGRATION_ENV_FILE="${BP_MIGRATION_ENV_FILE:-/etc/beerpassport/secrets/migration.env}"
SERVER_ENV_FILE="${BP_SERVER_ENV_FILE:-/etc/beerpassport/secrets/server.env}"
MIGRATION_HOME="${BP_MIGRATION_HOME:-/opt/beerpassport-admin}"
SERVER_NETWORK="beerpassport-backend"
IMAGE="149290600858.dkr.ecr.us-east-1.amazonaws.com/beerpassport-server-migrations"
ECR_LOGIN="${BP_ECR_LOGIN:-${SCRIPT_DIR}/ecr-login.py}"

[ "$#" -eq 2 ] || { echo "Expected migration image digest and source commit" >&2; exit 64; }
digest="$1"
commit="$2"
[[ "$digest" =~ ^sha256:[0-9a-f]{64}$ ]] || { echo "Invalid migration image digest" >&2; exit 64; }
[[ "$commit" =~ ^[0-9a-f]{40}$ ]] || { echo "Invalid source commit" >&2; exit 64; }

for file in "$MIGRATION_ENV_FILE" "$SERVER_ENV_FILE"; do
  [ -f "$file" ] && [ ! -L "$file" ] || { echo "Required database env file is missing or unsafe" >&2; exit 1; }
  [ "$(stat -c '%u:%a' "$file")" = "0:600" ] || { echo "Database env files must be root-owned, mode 600" >&2; exit 1; }
done

for entry in \
  "server-runtime-role-bootstrap.sql:d979842fec58f70d33bfa5fe000413adbf89f2f9f5eca0a07137c6884ba7df45" \
  "server-runtime-role.sql:69c430da97428b75ae1675047bc9e838212846719dcede4591783ef6f2f87e07" \
  "verify-server-runtime-role.sql:c2e72ef2ed7f5695d1d3b4fba0a4059cd37b019be89475667f9e821d40614c21"; do
  name="${entry%%:*}"
  expected="${entry#*:}"
  file="${ROLE_SQL_DIR}/${name}"
  [ -f "$file" ] && [ ! -L "$file" ] || { echo "Pinned runtime role SQL is missing or unsafe" >&2; exit 1; }
  [ "$(stat -c '%u:%a' "$file")" = "0:644" ] || { echo "Pinned runtime role SQL must be root-owned, mode 644" >&2; exit 1; }
  actual="$(sha256sum "$file" | awk '{print $1}')"
  [ "$actual" = "$expected" ] || { echo "Pinned runtime role SQL checksum mismatch" >&2; exit 1; }
done

# Validate both DB targets and reject accidental reuse of the runtime URL as
# the migration identity. The values themselves never reach output or argv.
python3 - "$MIGRATION_ENV_FILE" "$SERVER_ENV_FILE" <<'PY'
import sys
from urllib.parse import unquote, urlsplit

def get_url(path, only_database_url):
    entries = {}
    with open(path, encoding="utf-8") as source:
        for raw in source:
            line = raw.rstrip("\r\n")
            if not line or line.lstrip().startswith("#"):
                continue
            key, sep, value = line.partition("=")
            if not sep or key in entries:
                raise SystemExit("Database env file has an invalid or duplicate entry")
            entries[key] = value
    if "DATABASE_URL" not in entries or not entries["DATABASE_URL"]:
        raise SystemExit("Database env file is missing DATABASE_URL")
    if only_database_url and set(entries) != {"DATABASE_URL"}:
        raise SystemExit("Migration env file must contain only DATABASE_URL")
    return urlsplit(entries["DATABASE_URL"])

migration = get_url(sys.argv[1], True)
runtime = get_url(sys.argv[2], False)
for parsed in (migration, runtime):
    if (parsed.scheme not in ("postgres", "postgresql")
        or parsed.hostname != "beerpassport-postgres-1" or parsed.port != 5432
        or parsed.path != "/beerpassport" or not parsed.username or not parsed.password):
        raise SystemExit("Database env file targets are invalid")
if unquote(migration.username or "") == "beerpassport_server_runtime":
    raise SystemExit("Migration env must use a separate approved migration identity")
if unquote(runtime.username or "") != "beerpassport_server_runtime":
    raise SystemExit("Server env must use the dedicated runtime identity")
PY

command -v docker >/dev/null 2>&1 || { echo "Docker is unavailable" >&2; exit 1; }
command -v flock >/dev/null 2>&1 || { echo "flock is unavailable" >&2; exit 1; }
[ -x "$ECR_LOGIN" ] || { echo "ECR login helper is missing" >&2; exit 1; }
exec 9>"${MIGRATION_HOME}/migration.lock"
flock -n 9 || { echo "A migration or role update is already running" >&2; exit 1; }
config="$(mktemp -d)"
output="$(mktemp)"
chmod 700 "$config"
trap 'rm -rf "$config"; rm -f "$output"' EXIT
export DOCKER_CONFIG="$config"
"$ECR_LOGIN" "${IMAGE%%/*}"
ref="${IMAGE}@${digest}"
docker pull "$ref" >/dev/null
revision="$(docker image inspect --format '{{index .Config.Labels "org.opencontainers.image.revision"}}' "$ref")"
[ "$revision" = "$commit" ] || { echo "Migration image revision does not match reviewed source commit" >&2; exit 1; }

# Role administration requires the local postgres administrator. Keep the
# command fixed and pass only the checksum-verified grant SQL on stdin.
if ! docker exec --interactive beerpassport-postgres-1 \
  psql -X -q -w -h /var/run/postgresql -U postgres -d beerpassport \
  -v ON_ERROR_STOP=1 -v VERBOSITY=sqlstate -f - \
  < "${ROLE_SQL_DIR}/server-runtime-role.sql" >"$output" 2>&1; then
  sqlstate="$(python3 - "$output" <<'PY'
import re
import sys

try:
    with open(sys.argv[1], encoding="utf-8", errors="replace") as source:
        diagnostic = source.read()
except OSError:
    diagnostic = ""

match = re.search(
    r"^(?:psql:<stdin>:[0-9]+: )?ERROR:\s*([0-9A-Z]{5})\s*$",
    diagnostic,
    re.MULTILINE,
)
if match:
    print(match.group(1))
PY
)"
  if [ -n "$sqlstate" ]; then
    echo "Reviewed server runtime database grants failed (SQLSTATE ${sqlstate})" >&2
  else
    echo "Reviewed server runtime database grants failed" >&2
  fi
  exit 1
fi
if ! docker run --rm --interactive --network "$SERVER_NETWORK" --env-file "$SERVER_ENV_FILE" \
  "$ref" db execute --stdin --schema prisma/schema.prisma \
  < "${ROLE_SQL_DIR}/verify-server-runtime-role.sql" >"$output" 2>&1; then
  echo "Server runtime database privilege verification failed" >&2
  exit 1
fi
echo "Pinned server runtime database grants applied and verified."
