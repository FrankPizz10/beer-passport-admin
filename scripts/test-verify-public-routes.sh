#!/usr/bin/env bash
# Mocks public HTTP checks; no network or credentials are used.
set -euo pipefail
repo="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
mkdir -p "$tmp/bin"

cat > "$tmp/bin/curl" <<'MOCK'
#!/usr/bin/env bash
set -eu
url="${@: -1}"
if [[ "$url" == */secure/api/beers/ ]]; then
  [[ "$*" == *"Authorization:"* && "$*" == *"X-API-Key:"* ]] || exit 2
  [[ "$*" == *"--output /dev/null"* && "$*" == *"--write-out %{http_code}"* ]] || exit 2
  echo "${MOCK_UNAUTH_STATUS:-401}"
  exit 0
fi
if [[ "$url" == https://api.beer-passport.com/health ]]; then
  [[ "${MOCK_FAIL:-}" != app ]] || exit 22
  echo '{"ok":true,"db":"ok"}'
  exit 0
fi
if [[ "$url" == *admin-api.beer-passport.com* ]]; then
  [[ "${MOCK_FAIL:-}" != admin ]] || exit 22
  echo '{"ok":true}'
  exit 0
fi
echo "unexpected URL: $url" >&2
exit 2
MOCK
chmod +x "$tmp/bin/curl"

run_case() {
  local failure="$1" status="$2" rc=0
  PATH="$tmp/bin:$PATH" MOCK_FAIL="$failure" MOCK_UNAUTH_STATUS="$status" \
    BP_PUBLIC_APP_BASE_URL="https://api.beer-passport.com" \
    BP_ADMIN_HEALTH_URL="https://admin-api.beer-passport.com/admin-api/v1/health" \
    bash "$repo/scripts/verify-public-routes.sh" >"$tmp/output" 2>&1 || rc=$?
  echo "$rc"
}

[[ "$(run_case "" 401)" -eq 0 ]] || { cat "$tmp/output" >&2; echo "FAIL: expected route checks to pass" >&2; exit 1; }
echo "PASS: health, unauthenticated 401, and admin checks"

if [[ "$(run_case "" 200)" -eq 0 ]]; then echo "FAIL: protected route accepted missing credentials" >&2; exit 1; fi
grep -q 'should return 401' "$tmp/output"
echo "PASS: protected route must reject unauthenticated request"

if [[ "$(run_case app 401)" -eq 0 ]]; then echo "FAIL: unhealthy app was accepted" >&2; exit 1; fi
if [[ "$(run_case admin 401)" -eq 0 ]]; then echo "FAIL: unhealthy admin API was accepted" >&2; exit 1; fi
echo "PASS: app and admin health failures stop verification"
