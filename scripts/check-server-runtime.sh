#!/usr/bin/env bash
# Check the exact server image and host runtime environment before migration.
# Called only by the constrained BeerPassportCheckServerRuntime SSM document.
# Usage: check-server-runtime.sh <sha256:digest> <reviewed-source-commit>
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ENV_FILE="${BP_SERVER_ENV_FILE:-/etc/beerpassport/secrets/server.env}"
SERVER_HOME="${BP_SERVER_HOME:-/opt/beerpassport-admin}"
CADDYFILE="${BP_CADDYFILE:-/etc/beerpassport/caddy/Caddyfile}"
CADDY_SOURCE="${BP_CADDY_SOURCE:-${SCRIPT_DIR}/Caddyfile.production}"
CADDY_CONTAINER="beerpassport-caddy"
SERVER_NETWORK="beerpassport-backend"
IMAGE="149290600858.dkr.ecr.us-east-1.amazonaws.com/beerpassport-server-api"
[ "$#" -eq 2 ] || { echo "Expected digest and reviewed source commit" >&2; exit 64; }
digest="$1"
commit="$2"
[[ "$digest" =~ ^sha256:[0-9a-f]{64}$ ]] || { echo "Invalid image digest" >&2; exit 64; }
[[ "$commit" =~ ^[0-9a-f]{40}$ ]] || { echo "Invalid source commit" >&2; exit 64; }
[ -f "$ENV_FILE" ] && [ ! -L "$ENV_FILE" ] || { echo "Server runtime env file is missing or unsafe" >&2; exit 1; }
[ "$(stat -c '%u:%a' "$ENV_FILE")" = "0:600" ] || { echo "Server runtime env file must be root-owned, mode 600" >&2; exit 1; }
[ -f "$CADDYFILE" ] && [ ! -L "$CADDYFILE" ] || { echo "Caddy configuration file is missing or unsafe" >&2; exit 1; }
[ -f "$CADDY_SOURCE" ] && [ ! -L "$CADDY_SOURCE" ] || { echo "Reviewed Caddy configuration is missing" >&2; exit 1; }
BASELINE="$(mktemp)"
cat > "$BASELINE" <<'CADDY'
admin-api.beer-passport.com {
  reverse_proxy 127.0.0.1:4100
}
CADDY
if ! cmp -s "$CADDYFILE" "$BASELINE" && ! cmp -s "$CADDYFILE" "$CADDY_SOURCE"; then
  rm -f "$BASELINE"
  echo "Host Caddyfile differs from the reviewed baseline; inspect before release" >&2
  exit 1
fi
rm -f "$BASELINE"
python3 - "$ENV_FILE" <<'PY'
import sys
from urllib.parse import unquote, urlsplit
required = {
    "DATABASE_URL", "FIREBASE_TYPE", "FIREBASE_PROJECT_ID", "FIREBASE_PRIVATE_KEY_ID",
    "FIREBASE_PRIVATE_KEY", "FIREBASE_CLIENT_EMAIL", "FIREBASE_CLIENT_ID", "FIREBASE_AUTH_URI",
    "FIREBASE_TOKEN_URI", "FIREBASE_AUTH_PROVIDER_X509_CERT_URL",
    "FIREBASE_CLIENT_X509_CERT_URL", "FIREBASE_UNIVERSE_DOMAIN",
}
values = {}
with open(sys.argv[1], encoding="utf-8") as source:
    for raw in source:
        line = raw.rstrip("\r\n")
        if not line or line.lstrip().startswith("#"):
            continue
        key, sep, value = line.partition("=")
        if not sep or not key or key in values:
            raise SystemExit("Server runtime env file has an invalid or duplicate entry")
        values[key] = value
missing = sorted(key for key in required if not values.get(key))
if missing:
    raise SystemExit("Server runtime env file is missing required keys: " + ", ".join(missing))
url = urlsplit(values["DATABASE_URL"])
if (url.scheme not in ("postgres", "postgresql") or url.hostname != "beerpassport-postgres-1"
    or url.port != 5432 or url.path != "/beerpassport"
    or unquote(url.username or "") != "beerpassport_server_runtime" or not url.password):
    raise SystemExit("DATABASE_URL must target beerpassport-postgres-1:5432/beerpassport as beerpassport_server_runtime")
PY
command -v docker >/dev/null 2>&1 || { echo "Docker is unavailable" >&2; exit 1; }
command -v flock >/dev/null 2>&1 || { echo "flock is unavailable" >&2; exit 1; }
mkdir -p "$SERVER_HOME"
exec 9>"${SERVER_HOME}/server-runtime-check.lock"
flock -n 9 || { echo "Server runtime check is already running" >&2; exit 1; }
[ "$(docker inspect --format '{{.State.Status}}' "$CADDY_CONTAINER")" = running ] || { echo "Caddy is not running" >&2; exit 1; }
docker exec "$CADDY_CONTAINER" caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile >/dev/null || { echo "Current Caddy configuration is invalid" >&2; exit 1; }
cat "$CADDY_SOURCE" | docker exec -i "$CADDY_CONTAINER" caddy adapt --config /dev/stdin --adapter caddyfile >/dev/null || { echo "Reviewed app Caddy route configuration is invalid" >&2; exit 1; }
ECR_LOGIN="${BP_ECR_LOGIN:-${SCRIPT_DIR}/ecr-login.py}"
[ -x "$ECR_LOGIN" ] || { echo "ECR login helper is missing" >&2; exit 1; }
config="$(mktemp -d)"
chmod 700 "$config"
trap 'rm -rf "$config"' EXIT
export DOCKER_CONFIG="$config"
"$ECR_LOGIN" "${IMAGE%%/*}"
ref="${IMAGE}@${digest}"
docker pull "$ref"
revision="$(docker image inspect --format '{{index .Config.Labels "org.opencontainers.image.revision"}}' "$ref")"
[ "$revision" = "$commit" ] || { echo "Image revision label does not match reviewed source commit" >&2; exit 1; }
# This exact startup-config check fails for images still requiring the missing
# Secrets Manager value, so no migration can run until an environment-based
# runtime image has been reviewed and published.
docker run --rm --network "$SERVER_NETWORK" --env-file "$ENV_FILE" "$ref" node dist/src/Environment/environmentVariablesClient.js >/dev/null 2>&1 || {
  echo "Server image does not accept the provisioned host runtime environment" >&2
  exit 1
}
# Authenticate using Prisma's actual runtime client before any migration. The
# query is read-only and reports no connection string or driver error details.
docker run --rm --network "$SERVER_NETWORK" --env-file "$ENV_FILE" "$ref" node -e 'const { PrismaClient } = require("@prisma/client"); const p = new PrismaClient(); p.$queryRaw`SELECT 1`.then(() => { console.log("Server database connection succeeded."); return p.$disconnect(); }).catch(async () => { console.error("Server database connection failed."); await p.$disconnect(); process.exitCode = 1; });'
