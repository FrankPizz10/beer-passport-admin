#!/usr/bin/env bash
# Post-release checks for public app routing/auth and the existing admin API.
set -euo pipefail

APP_BASE_URL="${BP_PUBLIC_APP_BASE_URL:-https://api.beer-passport.com}"
ADMIN_HEALTH_URL="${BP_ADMIN_HEALTH_URL:-https://admin-api.beer-passport.com/admin-api/v1/health}"

app_health="$(curl --disable --fail --silent --show-error --retry 12 --retry-all-errors --retry-delay 5 --max-time 20 "${APP_BASE_URL%/}/health")"
jq -e '.ok == true and .db == "ok"' <<< "$app_health" >/dev/null || {
  echo "Public app health response did not confirm database readiness" >&2
  exit 1
}

# No Authorization or API key is sent. Only the status is captured; response
# bodies are discarded so error pages and accidental data are never logged.
unauth_status="$(curl --disable --silent --show-error --max-time 15 \
  -H 'Authorization:' -H 'X-API-Key:' \
  --output /dev/null --write-out '%{http_code}' \
  "${APP_BASE_URL%/}/secure/api/beers/")"
[[ "$unauth_status" == 401 ]] || {
  echo "Protected public route should return 401 without credentials (received HTTP ${unauth_status})" >&2
  exit 1
}

admin_health="$(curl --disable --fail --silent --show-error --retry 3 --retry-all-errors --retry-delay 3 --max-time 15 "$ADMIN_HEALTH_URL")"
jq -e '.ok == true' <<< "$admin_health" >/dev/null || {
  echo "Admin API health check failed after server release" >&2
  exit 1
}

echo "Public database health, unauthenticated route rejection, and admin API health passed."
