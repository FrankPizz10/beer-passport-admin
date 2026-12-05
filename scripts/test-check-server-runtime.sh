#!/usr/bin/env bash
# Disposable mock tests: no Docker daemon, network, or production access.
set -euo pipefail
repo="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
script="$repo/scripts/check-server-runtime.sh"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
mkdir -p "$tmp/bin"
cat > "$tmp/bin/docker" <<'MOCK'
#!/usr/bin/env bash
set -eu
echo "$*" >> "$MOCK_STATE/docker.log"
case "$1 ${2:-}" in
  "pull "*) exit 0 ;;
  "inspect --format") echo running ;;
  "image inspect") echo "$MOCK_COMMIT" ;;
  "exec "*)
    if [[ "$*" == *"caddy validate"* ]] && [ "$MOCK_FAIL" = caddyvalidate ]; then exit 1; fi
    if [[ "$*" == *"caddy adapt"* ]] && [ "$MOCK_FAIL" = caddyadapt ]; then exit 1; fi
    exit 0 ;;
  "run "*)
    if [[ "$*" == *"environmentVariablesClient.js"* ]]; then [ "$MOCK_FAIL" != loader ]; exit $?; fi
    if [[ "$*" == *"@prisma/client"* ]]; then [ "$MOCK_FAIL" != database ] || exit $?; echo "Server database connection succeeded."; exit 0; fi
    echo "Unexpected Docker run command" >&2; exit 2 ;;
  *) echo "Unexpected Docker command: $*" >&2; exit 2 ;;
esac
MOCK
cat > "$tmp/bin/stat" <<'MOCK'
#!/usr/bin/env bash
echo 0:600
MOCK
cat > "$tmp/bin/ecr-login" <<'MOCK'
#!/usr/bin/env bash
echo login >> "$MOCK_STATE/login.log"
MOCK
printf '#!/bin/sh\nexit 0\n' > "$tmp/bin/flock"
chmod +x "$tmp/bin/"*
write_env() {
  cat > "$1" <<'ENV'
DATABASE_URL=postgresql://beerpassport_server_runtime:disposable-test@beerpassport-postgres-1:5432/beerpassport?schema=public
FIREBASE_TYPE=service_account
FIREBASE_PROJECT_ID=test
FIREBASE_PRIVATE_KEY_ID=test
FIREBASE_PRIVATE_KEY=-----PRIVATE-KEY-----\nline
FIREBASE_CLIENT_EMAIL=test
FIREBASE_CLIENT_ID=test
FIREBASE_AUTH_URI=https://example.test
FIREBASE_TOKEN_URI=https://example.test
FIREBASE_AUTH_PROVIDER_X509_CERT_URL=https://example.test
FIREBASE_CLIENT_X509_CERT_URL=https://example.test
FIREBASE_UNIVERSE_DOMAIN=test
ENV
  chmod 600 "$1"
}
commit=bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb
args=(sha256:cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc "$commit")
base_env() {
  local state="$1" envfile="$2" fail="$3" image_commit="$4"
  PATH="$tmp/bin:$PATH" \
    BP_SERVER_ENV_FILE="$envfile" BP_SERVER_HOME="$state/home" BP_CADDYFILE="$state/Caddyfile" BP_CADDY_SOURCE="$repo/docs/ci-cd/Caddyfile.production" BP_ECR_LOGIN="$tmp/bin/ecr-login" \
    MOCK_STATE="$state" MOCK_FAIL="$fail" MOCK_COMMIT="$image_commit" \
    bash "$script" "${args[@]}"
}

# Missing runtime config stops before Docker/ECR interaction.
state="$tmp/missing"; mkdir -p "$state/home"; printf 'admin-api.beer-passport.com {\n  reverse_proxy 127.0.0.1:4100\n}\n' > "$state/Caddyfile"
if base_env "$state" "$state/missing.env" "" "$commit" >"$state/out" 2>&1; then echo "FAIL: missing env file accepted" >&2; exit 1; fi
[ ! -f "$state/docker.log" ] && [ ! -f "$state/login.log" ]
echo "PASS: missing runtime env file fails before image access"

# A role mismatch fails before image access.
state="$tmp/wrong-role"; mkdir -p "$state/home"; printf 'admin-api.beer-passport.com {\n  reverse_proxy 127.0.0.1:4100\n}\n' > "$state/Caddyfile"
write_env "$state/server.env"
sed 's/beerpassport_server_runtime/wrong_role/' "$state/server.env" > "$state/bad.env"
chmod 600 "$state/bad.env"
if base_env "$state" "$state/bad.env" "" "$commit" >"$state/out" 2>&1; then echo "FAIL: wrong DB role accepted" >&2; exit 1; fi
[ ! -f "$state/docker.log" ] && [ ! -f "$state/login.log" ]
echo "PASS: wrong DB role fails before image access"

# Image revision mismatch fails before starting the app config check.
state="$tmp/wrong-commit"; mkdir -p "$state/home"; printf 'admin-api.beer-passport.com {\n  reverse_proxy 127.0.0.1:4100\n}\n' > "$state/Caddyfile"; write_env "$state/server.env"
if base_env "$state" "$state/server.env" "" aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa >"$state/out" 2>&1; then echo "FAIL: wrong image commit accepted" >&2; exit 1; fi
grep -q 'image inspect' "$state/docker.log"
! grep -q 'environmentVariablesClient.js' "$state/docker.log"
echo "PASS: image source label is checked before runtime validation"

# An image that cannot accept host env exits before the migration can run.
state="$tmp/loader"; mkdir -p "$state/home"; printf 'admin-api.beer-passport.com {\n  reverse_proxy 127.0.0.1:4100\n}\n' > "$state/Caddyfile"; write_env "$state/server.env"
if base_env "$state" "$state/server.env" loader "$commit" >"$state/out" 2>&1; then echo "FAIL: secret-dependent runtime image accepted" >&2; exit 1; fi
grep -q 'environmentVariablesClient.js' "$state/docker.log"
! grep -q '@prisma/client' "$state/docker.log"
echo "PASS: image without host-env support fails before DB query"

# The accepted runtime image starts its config loader and authenticates with Prisma.
state="$tmp/success"; mkdir -p "$state/home"; printf 'admin-api.beer-passport.com {\n  reverse_proxy 127.0.0.1:4100\n}\n' > "$state/Caddyfile"; write_env "$state/server.env"
base_env "$state" "$state/server.env" "" "$commit" >"$state/out" 2>&1
grep -q 'environmentVariablesClient.js' "$state/docker.log"
grep -q '@prisma/client' "$state/docker.log"
grep -q 'Server database connection succeeded' "$state/out"
echo "PASS: host env validation and database authentication run before migration"

# A bad DB password or unreachable service aborts preflight.
state="$tmp/database"; mkdir -p "$state/home"; printf 'admin-api.beer-passport.com {\n  reverse_proxy 127.0.0.1:4100\n}\n' > "$state/Caddyfile"; write_env "$state/server.env"
if base_env "$state" "$state/server.env" database "$commit" >"$state/out" 2>&1; then echo "FAIL: failed DB auth accepted" >&2; exit 1; fi
grep -q '@prisma/client' "$state/docker.log"
! grep -q 'Server database connection succeeded' "$state/out"
echo "PASS: PostgreSQL authentication failure stops preflight"

# Unknown host Caddy routes fail before ECR access or migration.
state="$tmp/caddy-drift"; mkdir -p "$state/home"; write_env "$state/server.env"
printf 'admin-api.beer-passport.com {\n  reverse_proxy 127.0.0.1:4100\n}\ncustom.example.test {\n  respond 200\n}\n' > "$state/Caddyfile"
if base_env "$state" "$state/server.env" "" "$commit" >"$state/out" 2>&1; then echo "FAIL: unknown Caddy host accepted" >&2; exit 1; fi
[ ! -f "$state/login.log" ] && [ ! -f "$state/docker.log" ]
echo "PASS: Caddy drift fails before image access and migration"

# Invalid current or proposed Caddy configuration stops preflight.
state="$tmp/caddy-invalid"; mkdir -p "$state/home"; write_env "$state/server.env"
printf 'admin-api.beer-passport.com {\n  reverse_proxy 127.0.0.1:4100\n}\n' > "$state/Caddyfile"
if base_env "$state" "$state/server.env" caddyvalidate "$commit" >"$state/out" 2>&1; then echo "FAIL: invalid current Caddy config accepted" >&2; exit 1; fi
[ ! -f "$state/login.log" ]
echo "PASS: current Caddy validation fails before image access and migration"
state="$tmp/caddy-template-invalid"; mkdir -p "$state/home"; write_env "$state/server.env"
printf 'admin-api.beer-passport.com {\n  reverse_proxy 127.0.0.1:4100\n}\n' > "$state/Caddyfile"
if base_env "$state" "$state/server.env" caddyadapt "$commit" >"$state/out" 2>&1; then echo "FAIL: invalid proposed Caddy config accepted" >&2; exit 1; fi
[ ! -f "$state/login.log" ]
echo "PASS: proposed Caddy validation fails before image access and migration"
