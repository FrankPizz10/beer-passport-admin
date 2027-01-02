#!/usr/bin/env bash
# deploy-server.sh — deploy the BeerPassport app server beside PostgreSQL.
# Called only by the constrained BeerPassportDeployServer SSM document.
# Usage: deploy-server.sh <sha256:digest> <reviewed-source-commit>
set -euo pipefail
# Refuse direct invocation outside the coordinated host lock.
source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/require-release-lock.sh"

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SERVER_HOME="${BP_SERVER_HOME:-/opt/beerpassport-admin}"
ENV_FILE="${BP_SERVER_ENV_FILE:-/etc/beerpassport/secrets/server.env}"
CADDYFILE="${BP_CADDYFILE:-/etc/beerpassport/caddy/Caddyfile}"
CADDY_SOURCE="${BP_CADDY_SOURCE:-${SCRIPT_DIR}/Caddyfile.production}"
CADDY_CONTAINER="beerpassport-caddy"
APP_CONTAINER="beerpassport-server"
ROLLBACK_CONTAINER="beerpassport-server-rollback"
POSTGRES_CONTAINER="beerpassport-postgres-1"
ADMIN_CONTAINER="beerpassport-admin-api"
SERVER_NETWORK="beerpassport-backend"
SERVER_PORT=3000
HEALTH_URL="http://127.0.0.1:${SERVER_PORT}/health"
IMAGE="149290600858.dkr.ecr.us-east-1.amazonaws.com/beerpassport-server-api"
AWS_REGION="us-east-1"
CLOUDWATCH_LOG_GROUP="/beerpassport/production/server"
HEALTH_TRIES="${BP_SERVER_HEALTH_TRIES:-40}"
HEALTH_INTERVAL_SECONDS="${BP_SERVER_HEALTH_INTERVAL_SECONDS:-5}"

fail() { echo "ERROR: $*" >&2; exit 1; }
[ "$#" -eq 2 ] || fail "expected image digest and reviewed source commit"
DIGEST="$1"
SOURCE_COMMIT="$2"
[[ "$DIGEST" =~ ^sha256:[0-9a-f]{64}$ ]] || fail "invalid image digest"
[[ "$SOURCE_COMMIT" =~ ^[0-9a-f]{40}$ ]] || fail "invalid source commit"

command -v docker >/dev/null 2>&1 || fail "docker is unavailable"
command -v curl >/dev/null 2>&1 || fail "curl is unavailable"
[ -f "$ENV_FILE" ] && [ ! -L "$ENV_FILE" ] || fail "server runtime env file is missing or unsafe"
[ "$(stat -c '%u:%a' "$ENV_FILE")" = "0:600" ] || fail "server runtime env file must be root-owned, mode 600"
[ -f "$CADDYFILE" ] && [ ! -L "$CADDYFILE" ] || fail "Caddy configuration file is missing or unsafe"
[ -f "$CADDY_SOURCE" ] && [ ! -L "$CADDY_SOURCE" ] || fail "reviewed Caddy configuration is missing"

# Fail closed unless DATABASE_URL uses the dedicated server runtime role and
# the production PostgreSQL container on the shared backend network.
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

mkdir -p "$SERVER_HOME"
command -v flock >/dev/null 2>&1 || fail "flock is unavailable"
exec 9>"${SERVER_HOME}/server-deploy.lock"
flock -n 9 || fail "another server deployment is running"

# Protect existing services before switching the app image.
[ "$(docker inspect --format '{{.State.Status}}' "$CADDY_CONTAINER")" = running ] || fail "Caddy is not running"
[ "$(docker inspect --format '{{.State.Health.Status}}' "$POSTGRES_CONTAINER")" = healthy ] || fail "PostgreSQL is not healthy"
[ "$(docker inspect --format '{{.State.Health.Status}}' "$ADMIN_CONTAINER")" = healthy ] || fail "admin API is not healthy"
curl -fsS http://127.0.0.1:4100/admin-api/v1/health >/dev/null || fail "admin API health check failed"
docker exec "$POSTGRES_CONTAINER" pg_isready -U postgres -d beerpassport >/dev/null || fail "PostgreSQL readiness check failed"
docker network inspect "$SERVER_NETWORK" >/dev/null || fail "shared backend Docker network is missing"

# Authenticate and pull before touching the currently serving app container.
ECR_LOGIN="${BP_ECR_LOGIN:-${SCRIPT_DIR}/ecr-login.py}"
[ -x "$ECR_LOGIN" ] || fail "ECR login helper is missing"
TEMP_DOCKER_CONFIG="$(mktemp -d)"
chmod 700 "$TEMP_DOCKER_CONFIG"
export DOCKER_CONFIG="$TEMP_DOCKER_CONFIG"
trap 'rm -rf "$TEMP_DOCKER_CONFIG"' EXIT
"$ECR_LOGIN" "${IMAGE%%/*}"
IMAGE_REF="${IMAGE}@${DIGEST}"
docker pull "$IMAGE_REF"
IMAGE_COMMIT="$(docker image inspect --format '{{index .Config.Labels "org.opencontainers.image.revision"}}' "$IMAGE_REF")"
[ "$IMAGE_COMMIT" = "$SOURCE_COMMIT" ] || fail "image revision label does not match the reviewed source commit"

# The checked-in configuration is intentionally limited to the two reviewed
# public routes. Refuse to overwrite a host config that has drifted.
if ! cmp -s "$CADDYFILE" "$CADDY_SOURCE"; then
  BASELINE="$(mktemp)"
  cat > "$BASELINE" <<'CADDY'
admin-api.beer-passport.com {
  reverse_proxy 127.0.0.1:4100
}
CADDY
  if ! cmp -s "$CADDYFILE" "$BASELINE"; then
    rm -f "$BASELINE"
    fail "host Caddyfile differs from the reviewed baseline; inspect before deployment"
  fi
  rm -f "$BASELINE"
fi

OLD_REF=""
OLD_RENAMED=0
CANDIDATE_ATTEMPTED=0
CANDIDATE_CREATED=0
CADDY_CHANGED=0
CADDY_BACKUP="${SERVER_HOME}/Caddyfile.pre-server-release"
START_ERROR="${TEMP_DOCKER_CONFIG}/server-create.stderr"

report_startup_diagnostics() {
  # Read only the candidate's state and a bounded log tail. Never print raw
  # Docker errors or app logs, which may contain environment values.
  python3 - "$APP_CONTAINER" "$START_ERROR" <<'PY'
import re
import subprocess
import sys
from pathlib import Path

container, start_error = sys.argv[1:]

def docker_output(*args):
    try:
        result = subprocess.run(
            ["docker", *args, container],
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            encoding="utf-8",
            errors="replace",
            timeout=4,
        )
    except (OSError, subprocess.TimeoutExpired):
        return None
    return result.stdout if result.returncode == 0 else None

state = docker_output(
    "inspect", "--format",
    "{{.State.Status}} {{.State.ExitCode}} {{.State.OOMKilled}} {{.RestartCount}}",
)
match = re.fullmatch(
    r"(created|running|paused|restarting|removing|exited|dead) ([0-9]{1,3}) (true|false) ([0-9]{1,9})",
    (state or "").strip(),
)
if match:
    status, code, oom, restarts = match.groups()
    print(f"Startup container: state={status} exit={code} oom={oom} restarts={restarts}")
else:
    print("Startup container state unavailable.")

logs = docker_output("logs", "--tail", "80")
if logs is None:
    print("Startup logs unavailable from Docker.")

try:
    with Path(start_error).open("rb") as error_file:
        launch_error = error_file.read(65536).decode("utf-8", errors="replace")
except OSError:
    launch_error = ""

output = (logs or "") + "\n" + launch_error
markers = {
    "BeerPassport server runtime environment is configured": "Runtime environment validated",
    "Missing required BeerPassport server environment variables": "Runtime environment validation failed",
    "PostgreSQL is reachable": "Startup PostgreSQL query passed",
    "PostgreSQL readiness check": "Startup PostgreSQL query failed",
    '"event":"server_started"': "HTTP listener started",
    "Failed to parse private key": "Firebase private key parsing failed",
    "ERR_OSSL": "OpenSSL initialization failed",
    "MODULE_NOT_FOUND": "Node.js module loading failed",
    "ERR_DLOPEN_FAILED": "Node.js native module loading failed",
    "PrismaClientInitializationError": "Prisma client initialization failed",
    "libssl": "OpenSSL library was mentioned",
    "EADDRINUSE": "App listen address already in use",
    "unknown log opt": "Docker rejected a logging option",
    "failed to initialize logging driver": "Docker logging driver initialization failed",
}
matches = [label for marker, label in markers.items() if marker in output]
codes = sorted(set(re.findall(r"\bP[0-9]{4}\b", output)))[:8]
for label in matches:
    print(f"Startup diagnostic: {label}")
for code in codes:
    print(f"Startup diagnostic: Prisma {code}")
if not matches and not codes:
    print("No recognized startup markers were available.")
PY
}

cleanup() {
  status=$?
  trap - EXIT ERR
  if [ "$status" -ne 0 ]; then
    echo "Server deployment failed; restoring prior app and Caddy configuration." >&2
    if [ "$CANDIDATE_ATTEMPTED" = 1 ]; then
      report_startup_diagnostics >&2 || true
    fi
    if [ "$CADDY_CHANGED" = 1 ] && [ -f "$CADDY_BACKUP" ]; then
      cat "$CADDY_BACKUP" > "$CADDYFILE" || true
      docker exec "$CADDY_CONTAINER" caddy reload --config /etc/caddy/Caddyfile --adapter caddyfile >/dev/null 2>&1 || true
    fi
    if [ "$CANDIDATE_CREATED" = 1 ]; then
      docker rm -f "$APP_CONTAINER" >/dev/null 2>&1 || true
    fi
    if [ "$OLD_RENAMED" = 1 ]; then
      docker rename "$ROLLBACK_CONTAINER" "$APP_CONTAINER" >/dev/null 2>&1 || true
      docker start "$APP_CONTAINER" >/dev/null 2>&1 || true
      for attempt in $(seq 1 "$HEALTH_TRIES"); do
        if curl -fsS "$HEALTH_URL" >/dev/null 2>&1; then break; fi
        sleep "$HEALTH_INTERVAL_SECONDS"
      done
    fi
  fi
  rm -rf "$TEMP_DOCKER_CONFIG"
  exit "$status"
}
trap cleanup EXIT

if docker container inspect "$APP_CONTAINER" >/dev/null 2>&1; then
  curl -fsS "$HEALTH_URL" >/dev/null || fail "currently serving app server is unhealthy; refusing to replace it"
  if docker container inspect "$ROLLBACK_CONTAINER" >/dev/null 2>&1; then docker rm "$ROLLBACK_CONTAINER" >/dev/null; fi
  OLD_REF="$(docker inspect --format '{{.Config.Image}}' "$APP_CONTAINER")"
  docker stop "$APP_CONTAINER" >/dev/null
  docker rename "$APP_CONTAINER" "$ROLLBACK_CONTAINER"
  OLD_RENAMED=1
else
  docker container inspect "$ROLLBACK_CONTAINER" >/dev/null 2>&1 && fail "rollback container exists without an active server; inspect before deploying" || true
fi

# The internal database network cannot publish a host port on its own.
# Create the loopback binding on the bridge and attach the database network before startup.
CANDIDATE_ATTEMPTED=1
docker create \
  --name "$APP_CONTAINER" \
  --restart unless-stopped \
  --network bridge \
  --log-driver awslogs \
  --log-opt "awslogs-region=${AWS_REGION}" \
  --log-opt "awslogs-group=${CLOUDWATCH_LOG_GROUP}" \
  --log-opt 'tag=beerpassport-server/{{.FullID}}' \
  --log-opt awslogs-create-group=false \
  --log-opt mode=non-blocking \
  --log-opt max-buffer-size=4m \
  --env-file "$ENV_FILE" \
  -e "PORT=${SERVER_PORT}" \
  -p "127.0.0.1:${SERVER_PORT}:${SERVER_PORT}" \
  --memory 512m \
  --label "com.beerpassport.source-commit=${SOURCE_COMMIT}" \
  "$IMAGE_REF" >/dev/null 2>"$START_ERROR" || fail "Docker could not create the candidate server container"
CANDIDATE_CREATED=1
docker network connect "$SERVER_NETWORK" "$APP_CONTAINER" >/dev/null 2>>"$START_ERROR" \
  || fail "Docker could not connect the candidate server container to the backend network"
docker start "$APP_CONTAINER" >/dev/null 2>>"$START_ERROR" \
  || fail "Docker could not start the candidate server container"

healthy=0
for attempt in $(seq 1 "$HEALTH_TRIES"); do
  if curl -fsS "$HEALTH_URL" >/dev/null 2>&1; then healthy=1; break; fi
  sleep "$HEALTH_INTERVAL_SECONDS"
done
[ "$healthy" = 1 ] || fail "new server did not pass its database-backed /health check"

if ! cmp -s "$CADDYFILE" "$CADDY_SOURCE"; then
  cp -p "$CADDYFILE" "$CADDY_BACKUP"
  CADDY_CHANGED=1
  cat "$CADDY_SOURCE" > "$CADDYFILE"
  docker exec "$CADDY_CONTAINER" caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile >/dev/null
  docker exec "$CADDY_CONTAINER" caddy reload --config /etc/caddy/Caddyfile --adapter caddyfile >/dev/null
fi

# Verify protected services remain healthy after the route is active.
[ "$(docker inspect --format '{{.State.Health.Status}}' "$POSTGRES_CONTAINER")" = healthy ] || fail "PostgreSQL health regressed"
[ "$(docker inspect --format '{{.State.Health.Status}}' "$ADMIN_CONTAINER")" = healthy ] || fail "admin API health regressed"
[ "$(docker inspect --format '{{.State.Status}}' "$CADDY_CONTAINER")" = running ] || fail "Caddy stopped after reload"
curl -fsS http://127.0.0.1:4100/admin-api/v1/health >/dev/null || fail "admin API health regressed"
curl -fsS "$HEALTH_URL" >/dev/null || fail "app server health regressed"

printf '%s\n' "$IMAGE_REF" > "${SERVER_HOME}/current-server-image.tmp"
mv "${SERVER_HOME}/current-server-image.tmp" "${SERVER_HOME}/current-server-image"
printf '%s\n' "$SOURCE_COMMIT" > "${SERVER_HOME}/current-server-commit.tmp"
mv "${SERVER_HOME}/current-server-commit.tmp" "${SERVER_HOME}/current-server-commit"
if [ -n "$OLD_REF" ]; then
  printf '%s\n' "$OLD_REF" > "${SERVER_HOME}/previous-server-image.tmp"
  mv "${SERVER_HOME}/previous-server-image.tmp" "${SERVER_HOME}/previous-server-image"
fi
CANDIDATE_ATTEMPTED=0
CANDIDATE_CREATED=0
OLD_RENAMED=0
CADDY_CHANGED=0
echo "Server deployment and local service checks succeeded for ${SOURCE_COMMIT} (${DIGEST})."
