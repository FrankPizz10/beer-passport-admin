#!/usr/bin/env bash
# Disposable mock tests: no Docker daemon, network, or production access.
set -euo pipefail
# Run the helper with a disposable coordinator lock, as on the host.
locked() {
  BP_RELEASE_LOCK_PATH="$tmp/production-release.lock" bash -c '
    exec 8>"$BP_RELEASE_LOCK_PATH"
    flock -n 8
    exec bash "$@"
  ' _ "$@"
}
repo="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
script="$repo/scripts/deploy-server.sh"
config="$repo/docs/ci-cd/Caddyfile.production"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
mkdir -p "$tmp/bin"

cat > "$tmp/bin/docker" <<'MOCK'
#!/usr/bin/env bash
set -eu
case "$1 ${2:-}" in
  "container inspect")
    case "$3" in
      beerpassport-server) test -f "$MOCK_STATE/active" ;;
      beerpassport-server-rollback) test -f "$MOCK_STATE/rollback" ;;
      *) exit 1 ;;
    esac ;;
  "inspect --format")
    case "$3:$4" in
      '{{.State.Status}}:beerpassport-caddy') echo running ;;
      '{{.State.Health.Status}}:beerpassport-postgres-1') echo healthy ;;
      '{{.State.Health.Status}}:beerpassport-admin-api') echo healthy ;;
      '{{.Config.Image}}:beerpassport-server') echo '149290600858.dkr.ecr.us-east-1.amazonaws.com/beerpassport-server-api@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' ;;
      '{{.State.Status}} {{.State.ExitCode}} {{.State.OOMKilled}} {{.RestartCount}}:beerpassport-server')
        test -f "$MOCK_STATE/new" && echo 'restarting 1 false 3' ;;
      *) echo "unexpected inspect $3 $4" >&2; exit 2 ;;
    esac ;;
  "network inspect") exit 0 ;;
  "image inspect") echo "$MOCK_COMMIT" ;;
  "pull "*) exit 0 ;;
  "exec "*)
    if [[ "$*" == *"caddy validate"* ]] && [ "$MOCK_FAIL" = caddyvalidate ]; then exit 1; fi
    if [[ "$*" == *"caddy reload"* ]] && [ "$MOCK_FAIL" = caddyreload ]; then exit 1; fi
    exit 0 ;;
  "stop "*) exit 0 ;;
  "rename "*)
    if [ "$2" = beerpassport-server ]; then mv "$MOCK_STATE/active" "$MOCK_STATE/rollback"; else mv "$MOCK_STATE/rollback" "$MOCK_STATE/active"; fi ;;
  "rm -f") rm -f "$MOCK_STATE/active" "$MOCK_STATE/new" ;;
  "rm ") rm -f "$MOCK_STATE/rollback" ;;
  "start "*) touch "$MOCK_STATE/active" "$MOCK_STATE/new" ;;
  "create "*)
    if [ "$MOCK_FAIL" = run ]; then echo 'unknown log opt: private-launch-value' >&2; exit 1; fi
    [[ " $* " == *" --network bridge "* ]] || exit 2
    [[ " $* " == *" --env-file $BP_SERVER_ENV_FILE "* ]] || exit 2
    [[ " $* " == *" -p 127.0.0.1:3000:3000 "* ]] || exit 2
    printf '%s\n' "$*" >> "$MOCK_STATE/run-args"
    touch "$MOCK_STATE/created" ;;
  "network connect") [[ "$*" == *"beerpassport-backend beerpassport-server"* ]] || exit 2 ;;
  "logs --tail")
    test "$3 $4" = '80 beerpassport-server' && test -f "$MOCK_STATE/new" || exit 2
    if [ "$MOCK_FAIL" = health_no_logs ]; then
      echo 'remote logger unavailable: private-docker-error-value' >&2
      exit 1
    fi
    echo 'PostgreSQL is reachable'
    echo 'Failed to parse private key: private-startup-value postgresql://user:private-password@host/database' >&2
    echo 'Prisma error code P1001: private-database-value' >&2 ;;
  *) echo "unexpected mocked Docker command: $1 ${2:-}" >&2; exit 2 ;;
esac
MOCK
cat > "$tmp/bin/curl" <<'MOCK'
#!/usr/bin/env bash
url="${@: -1}"
if [[ "$url" == *"4100/admin-api/v1/health"* ]] && [ "$MOCK_FAIL" = admin ]; then exit 1; fi
if [[ "$url" == *":3000/health"* && "$MOCK_FAIL" == health* ]] && [ -f "$MOCK_STATE/new" ]; then exit 1; fi
exit 0
MOCK
cat > "$tmp/bin/stat" <<'MOCK'
#!/usr/bin/env bash
echo 0:600
MOCK
cat > "$tmp/bin/ecr-login" <<'MOCK'
#!/usr/bin/env bash
echo login >> "$MOCK_STATE/order"
MOCK
printf '#!/bin/sh\nexit 0\n' > "$tmp/bin/sleep"
printf '#!/bin/sh\nexit 0\n' > "$tmp/bin/flock"
chmod +x "$tmp/bin/"*

write_env() {
  local path="$1"
  cat > "$path" <<'ENV'
DATABASE_URL=postgresql://beerpassport_server_runtime:disposable-test@beerpassport-postgres-1:5432/beerpassport?schema=public
FIREBASE_TYPE=service_account
FIREBASE_PROJECT_ID=test
FIREBASE_PRIVATE_KEY_ID=test
FIREBASE_PRIVATE_KEY=\n-----PRIVATE KEY-----\n
FIREBASE_CLIENT_EMAIL=test
FIREBASE_CLIENT_ID=test
FIREBASE_AUTH_URI=https://example.test
FIREBASE_TOKEN_URI=https://example.test
FIREBASE_AUTH_PROVIDER_X509_CERT_URL=https://example.test
FIREBASE_CLIENT_X509_CERT_URL=https://example.test
FIREBASE_UNIVERSE_DOMAIN=test
ENV
  chmod 600 "$path"
}

run_case() {
  local name="$1" failure="$2" initial="$3"
  local state="$tmp/$name"
  mkdir -p "$state/home"
  write_env "$state/server.env"
  printf 'admin-api.beer-passport.com {\n  reverse_proxy 127.0.0.1:4100\n}\n' > "$state/Caddyfile"
  [ "$initial" != active ] || touch "$state/active"
  [ "$initial" != rollback ] || touch "$state/rollback"
  local rc=0
  PATH="$tmp/bin:$PATH" \
    BP_SERVER_HOME="$state/home" BP_SERVER_ENV_FILE="$state/server.env" \
    BP_CADDYFILE="$state/Caddyfile" BP_CADDY_SOURCE="$config" BP_ECR_LOGIN="$tmp/bin/ecr-login" \
    BP_SERVER_HEALTH_TRIES=2 BP_SERVER_HEALTH_INTERVAL_SECONDS=0 \
    MOCK_STATE="$state" MOCK_FAIL="$failure" \
    MOCK_COMMIT=bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb locked "$script" \
    sha256:cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc \
    bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb >"$state/output" 2>&1 || rc=$?
  echo "$rc"
}

# First app deployment succeeds and adds only the reviewed app route.
state="$tmp/success"
mkdir -p "$state/home"
write_env "$state/server.env"
printf 'admin-api.beer-passport.com {\n  reverse_proxy 127.0.0.1:4100\n}\n' > "$state/Caddyfile"
PATH="$tmp/bin:$PATH" BP_SERVER_HOME="$state/home" BP_SERVER_ENV_FILE="$state/server.env" \
  BP_CADDYFILE="$state/Caddyfile" BP_CADDY_SOURCE="$config" BP_ECR_LOGIN="$tmp/bin/ecr-login" \
  BP_SERVER_HEALTH_TRIES=2 BP_SERVER_HEALTH_INTERVAL_SECONDS=0 MOCK_STATE="$state" MOCK_FAIL="" \
  MOCK_COMMIT=bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb locked "$script" \
  sha256:cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc \
  bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb >"$state/output" 2>&1 || { cat "$state/output" >&2; exit 1; }
test -f "$state/active" && test ! -f "$state/rollback"
cmp -s "$state/Caddyfile" "$config"
grep -q -- '--log-driver awslogs' "$state/run-args" || { echo "FAIL: server awslogs driver is missing" >&2; exit 1; }
grep -q -- '--log-opt awslogs-group=/beerpassport/production/server' "$state/run-args" || { echo "FAIL: server CloudWatch group is incorrect" >&2; exit 1; }
grep -Fq -- '--log-opt tag=beerpassport-server/{{.FullID}}' "$state/run-args" || { echo "FAIL: Docker Engine stream tag is missing" >&2; exit 1; }
grep -q -- '--log-opt awslogs-create-group=false' "$state/run-args" || { echo "FAIL: Docker must not create CloudWatch groups" >&2; exit 1; }
grep -q -- '--log-opt mode=non-blocking' "$state/run-args" || { echo "FAIL: Docker awslogs must use non-blocking delivery" >&2; exit 1; }
printf 'PASS: first deployment preserved admin route and added reviewed app route\n'

# A DB-backed health failure restores the previous container and Caddy config.
state="$tmp/health-fail"
if [ "$(run_case health-fail health active)" -eq 0 ]; then echo "FAIL: health failure succeeded" >&2; exit 1; fi
test -f "$state/active" && test ! -f "$state/new" && test ! -f "$state/rollback"
grep -q 'reverse_proxy 127.0.0.1:4100' "$state/Caddyfile"
grep -Fq 'Startup container: state=restarting exit=1 oom=false restarts=3' "$state/output"
grep -Fq 'Startup diagnostic: Startup PostgreSQL query passed' "$state/output"
grep -Fq 'Startup diagnostic: Firebase private key parsing failed' "$state/output"
grep -Fq 'Startup diagnostic: Prisma P1001' "$state/output"
if grep -Eq 'private-(startup|database)-value|private-password|postgresql://' "$state/output"; then
  echo "FAIL: startup output exposed raw application logs" >&2; exit 1
fi
printf 'PASS: app health failure reported safe startup markers and restored the previous server\n'

state="$tmp/health-no-logs"
if [ "$(run_case health-no-logs health_no_logs active)" -eq 0 ]; then echo "FAIL: health failure succeeded" >&2; exit 1; fi
test -f "$state/active" && test ! -f "$state/new" && test ! -f "$state/rollback"
grep -Fq 'Startup container: state=restarting exit=1 oom=false restarts=3' "$state/output"
grep -Fq 'Startup logs unavailable from Docker.' "$state/output"
if grep -Fq 'private-docker-error-value' "$state/output"; then
  echo "FAIL: startup output exposed the raw Docker logs error" >&2; exit 1
fi
printf 'PASS: container state remains available when Docker logs fail\n'

state="$tmp/run-fail"
if [ "$(run_case run-fail run active)" -eq 0 ]; then echo "FAIL: launch failure succeeded" >&2; exit 1; fi
test -f "$state/active" && test ! -f "$state/new" && test ! -f "$state/rollback"
grep -Fq 'Startup diagnostic: Docker rejected a logging option' "$state/output"
if grep -Fq 'private-launch-value' "$state/output"; then
  echo "FAIL: startup output exposed the raw Docker launch error" >&2; exit 1
fi
printf 'PASS: launch failure reported a safe marker and restored the previous server\n'

# Invalid DB identity is rejected before any Docker deployment operation.
state="$tmp/bad-role"
mkdir -p "$state/home"
write_env "$state/server.env"
sed 's/beerpassport_server_runtime/wrong_role/' "$state/server.env" > "$state/invalid.env"
chmod 600 "$state/invalid.env"
printf 'admin-api.beer-passport.com {\n  reverse_proxy 127.0.0.1:4100\n}\n' > "$state/Caddyfile"
if PATH="$tmp/bin:$PATH" BP_SERVER_HOME="$state/home" BP_SERVER_ENV_FILE="$state/invalid.env" \
  BP_CADDYFILE="$state/Caddyfile" BP_CADDY_SOURCE="$config" BP_ECR_LOGIN="$tmp/bin/ecr-login" \
  MOCK_STATE="$state" MOCK_FAIL="" MOCK_COMMIT=bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb \
  locked "$script" sha256:cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc \
  bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb >"$state/output" 2>&1; then
  echo "FAIL: invalid server database role was accepted" >&2; exit 1
fi
[ ! -f "$state/order" ] || { echo "FAIL: ECR login ran before DB role validation" >&2; exit 1; }
printf 'PASS: wrong database role rejected before image pull\n'

# A Caddy config validation failure restores the baseline and old container.
state="$tmp/caddy-fail"
if [ "$(run_case caddy-fail caddyvalidate active)" -eq 0 ]; then echo "FAIL: Caddy validation failure succeeded" >&2; exit 1; fi
test -f "$state/active" && test ! -f "$state/new" && test ! -f "$state/rollback"
grep -q 'reverse_proxy 127.0.0.1:4100' "$state/Caddyfile"
if grep -q '^api\.beer-passport.com' "$state/Caddyfile"; then echo "FAIL: failed Caddy update was not reverted" >&2; exit 1; fi
printf 'PASS: Caddy validation failure restored app and admin-only route\n'

# Unknown host Caddy changes are never overwritten.
state="$tmp/caddy-drift"
mkdir -p "$state/home"
write_env "$state/server.env"
printf 'admin-api.beer-passport.com {\n  reverse_proxy 127.0.0.1:4100\n}\ncustom.example.com {\n  respond 200\n}\n' > "$state/Caddyfile"
if PATH="$tmp/bin:$PATH" BP_SERVER_HOME="$state/home" BP_SERVER_ENV_FILE="$state/server.env" \
  BP_CADDYFILE="$state/Caddyfile" BP_CADDY_SOURCE="$config" BP_ECR_LOGIN="$tmp/bin/ecr-login" \
  MOCK_STATE="$state" MOCK_FAIL="" MOCK_COMMIT=bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb \
  locked "$script" sha256:cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc \
  bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb >"$state/output" 2>&1; then
  echo "FAIL: Caddy drift was overwritten" >&2; exit 1
fi
grep -q 'custom.example.com' "$state/Caddyfile"
printf 'PASS: unknown Caddy configuration is preserved and deployment stops\n'
