#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SERVER_DIR="$ROOT_DIR/server"
cd "$ROOT_DIR"

EXPECTED_NODE="$(tr -d '[:space:]' < .nvmrc)"
ACTUAL_NODE="$(node -p 'process.versions.node.split(".")[0]')"
if [[ "$ACTUAL_NODE" != "$EXPECTED_NODE" ]]; then
  echo "BeerPassport Admin local development requires Node $EXPECTED_NODE. Run 'nvm use' and retry." >&2
  exit 1
fi

if [[ ! -x node_modules/.bin/react-scripts || ! -x "$SERVER_DIR/node_modules/.bin/ts-node" ]]; then
  echo "Dependencies are missing. Run 'npm ci' and 'npm ci --prefix server', then retry." >&2
  exit 1
fi

if ! node -e "require.resolve('react-scripts/scripts/start'); require.resolve('react-dev-utils/crossSpawn')" >/dev/null 2>&1; then
  echo "Frontend dependencies are incomplete. Run 'npm ci' and retry." >&2
  exit 1
fi
if ! (cd "$SERVER_DIR" && node -e "const { PrismaClient } = require('@prisma/client'); if (typeof PrismaClient !== 'function') process.exit(1)") >/dev/null 2>&1; then
  echo "Admin API dependencies are incomplete. Run 'npm ci --prefix server' and retry." >&2
  exit 1
fi

node <<'NODE'
const fs = require('node:fs');
const env = {};
for (const line of fs.readFileSync('.env', 'utf8').split(/\r?\n/)) {
  const match = line.match(/^\s*([^=\s]+)\s*=\s*(.*)$/);
  if (match) env[match[1]] = match[2].trim().replace(/^['"]|['"]$/g, '');
}
const required = [
  'REACT_APP_API_KEY',
  'REACT_APP_AUTH_DOMAIN',
  'REACT_APP_PROJECT_ID',
  'REACT_APP_STORAGE_BUCKET',
  'REACT_APP_MESSAGE_SENDER_ID',
  'REACT_APP_APP_ID',
];
const missing = required.filter((key) => !env[key]);
if (missing.length) {
  console.error(`Missing Firebase web config in .env: ${missing.join(', ')}`);
  process.exit(1);
}
if (env.REACT_APP_PROJECT_ID !== 'beerpassport-b31d8') {
  console.error('Local admin auth must use Firebase project beerpassport-b31d8.');
  process.exit(1);
}
NODE

check_tcp() {
  node -e '
    const net = require("node:net");
    const socket = net.createConnection({ host: "127.0.0.1", port: Number(process.argv[1]) });
    socket.setTimeout(1000);
    socket.once("connect", () => { socket.destroy(); process.exit(0); });
    socket.once("error", () => process.exit(1));
    socket.once("timeout", () => process.exit(1));
  ' "$1" >/dev/null 2>&1
}

if ! check_tcp 54329; then
  echo "Shared PostgreSQL is not listening on 127.0.0.1:54329. Start the local backend Compose stack first." >&2
  exit 1
fi

AUTH_CONFIG_URL="http://127.0.0.1:9099/emulator/v1/projects/beerpassport-b31d8/config"
if ! curl --fail --silent --max-time 2 --output /dev/null "$AUTH_CONFIG_URL"; then
  echo "Firebase Auth Emulator for beerpassport-b31d8 is not responding on 127.0.0.1:9099. Start it with the mobile app's npm run ios:simulator command." >&2
  exit 1
fi

CLIENT_PORT=3001
SERVER_PORT=4100
if check_tcp "$CLIENT_PORT"; then
  echo "Port $CLIENT_PORT is already in use. Stop that process before starting the admin client." >&2
  exit 1
fi

API_ALREADY_RUNNING=false
if curl --fail --silent --max-time 1 --output /dev/null "http://127.0.0.1:$SERVER_PORT/admin-api/v1/health"; then
  API_ALREADY_RUNNING=true
elif check_tcp "$SERVER_PORT"; then
  echo "Port $SERVER_PORT is in use by a service that is not the BeerPassport Admin API." >&2
  exit 1
fi

export PORT="$CLIENT_PORT"
export HOST="127.0.0.1"
export REACT_APP_ADMIN_API_URL="http://127.0.0.1:$SERVER_PORT"
export REACT_APP_SERVER_URL="http://127.0.0.1:3000"
export REACT_APP_USE_AUTH_EMULATOR=true
export REACT_APP_AUTH_EMULATOR_URL="http://127.0.0.1:9099"

SERVER_PID=""
cleanup() {
  if [[ -n "$SERVER_PID" ]] && kill -0 "$SERVER_PID" 2>/dev/null; then
    echo "Stopping the local BeerPassport Admin API..."
    kill -TERM "$SERVER_PID" 2>/dev/null || true
    wait "$SERVER_PID" 2>/dev/null || true
  fi
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

if [[ "$API_ALREADY_RUNNING" == false ]]; then
  (
    cd "$SERVER_DIR"
    export LOCAL_ADMIN_DEV=true
    export DATABASE_URL="postgresql://beerpassport:beerpassport-local-only@127.0.0.1:54329/beerpassport_dev?schema=public"
    export PORT="$SERVER_PORT"
    export HOST="127.0.0.1"
    export ADMIN_ORIGIN="http://localhost:$CLIENT_PORT"
    export FIREBASE_AUTH_EMULATOR_HOST="127.0.0.1:9099"
    export FIREBASE_PROJECT_ID="beerpassport-b31d8"
    export ADMIN_OWNER_UID="local-alex"
    unset DATABASE_URL_WRITE DATABASE_URL_ADMIN_ACCESS_WRITE DATABASE_URL_CATALOG_WRITE
    unset DATABASE_URL_COLLECTION_ADMIN_WRITE DATABASE_URL_DISCOVERY_WRITE
    unset FIREBASE_TYPE FIREBASE_PRIVATE_KEY_ID FIREBASE_PRIVATE_KEY FIREBASE_CLIENT_EMAIL
    unset FIREBASE_CLIENT_ID FIREBASE_AUTH_URI FIREBASE_TOKEN_URI
    unset FIREBASE_AUTH_PROVIDER_X509_CERT_URL FIREBASE_CLIENT_X509_CERT_URL FIREBASE_UNIVERSE_DOMAIN
    unset GA4_PROPERTY_ID ADMIN_IMAGE_BUCKET ADMIN_IMAGE_REGION AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY
    exec ./node_modules/.bin/ts-node --transpile-only src/index.ts
  ) &
  SERVER_PID=$!

  API_READY=false
  for _ in {1..30}; do
    if curl --fail --silent --max-time 1 --output /dev/null "http://127.0.0.1:$SERVER_PORT/admin-api/v1/health"; then
      API_READY=true
      break
    fi
    if ! kill -0 "$SERVER_PID" 2>/dev/null; then
      wait "$SERVER_PID" || true
      break
    fi
    sleep 1
  done
  if [[ "$API_READY" != true ]]; then
    echo "BeerPassport Admin API did not become ready at http://127.0.0.1:$SERVER_PORT." >&2
    exit 1
  fi
else
  echo "Reusing the BeerPassport Admin API already running on port $SERVER_PORT."
fi

echo "Starting BeerPassport Admin at http://localhost:$CLIENT_PORT with shared local PostgreSQL and Firebase Auth Emulator."
npm start
