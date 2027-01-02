#!/usr/bin/env bash
# Operator installs this reviewed script root-owned beside ecr-login.py.
# The fixed SSM document accepts only a digest and chooses the registry.
set -euo pipefail
# Refuse direct invocation outside the coordinated host lock.
source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/require-release-lock.sh"
[ "$#" -eq 1 ] || { echo "Expected migration image reference" >&2; exit 64; }
ref="$1"
[[ "$ref" =~ ^149290600858\.dkr\.ecr\.us-east-1\.amazonaws\.com/beerpassport-server-migrations@sha256:[0-9a-f]{64}$ ]] || { echo "Invalid migration image" >&2; exit 64; }
env_file=/etc/beerpassport/secrets/migration.env
[ -f "$env_file" ] && [ ! -L "$env_file" ] || { echo "Migration env missing" >&2; exit 1; }
[ "$(stat -c '%u:%a' "$env_file")" = "0:600" ] || { echo "Migration env must be root owned, mode 600" >&2; exit 1; }
# Refuse a migration credential pointed at any other database. Do not print it.
python3 - "$env_file" <<'PY'
import sys
from urllib.parse import urlsplit
with open(sys.argv[1], encoding="utf-8") as source:
    lines = [line.rstrip("\n") for line in source if line.strip() and not line.startswith("#")]
if len(lines) != 1 or not lines[0].startswith("DATABASE_URL="):
    raise SystemExit("Migration env must contain only DATABASE_URL")
url = urlsplit(lines[0].split("=", 1)[1])
if (url.scheme not in ("postgres", "postgresql") or url.hostname != "beerpassport-postgres-1"
    or url.port != 5432 or url.path != "/beerpassport" or not url.username or not url.password):
    raise SystemExit("Migration database target is invalid")
PY
# Serialize direct invocations as well as workflow releases.
exec 9>/opt/beerpassport-admin/migration.lock
flock -n 9 || { echo "Migration already running" >&2; exit 1; }
config="$(mktemp -d)"
trap 'rm -rf "$config"' EXIT
export DOCKER_CONFIG="$config"
"$(dirname "$0")/ecr-login.py" 149290600858.dkr.ecr.us-east-1.amazonaws.com
docker pull "$ref"
docker run --rm --network beerpassport-backend --env-file "$env_file" "$ref"
