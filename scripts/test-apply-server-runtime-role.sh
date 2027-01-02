#!/usr/bin/env bash
# Mocked test for pinned post-migration database grants; never contacts AWS/DB.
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
source_script="$repo/scripts/apply-server-runtime-role.sh"

document_file="$repo/docs/ci-cd/ssm-apply-server-runtime-role-document.json"
installer_document_file="$repo/docs/ci-cd/ssm-install-server-runtime-role-helper-document.json"
python3 - "$document_file" "$installer_document_file" <<'PY'
import json
import sys

with open(sys.argv[1], encoding="utf-8") as source:
    document = json.load(source)
command = document["mainSteps"][0]["inputs"]["runCommand"]
expected = "exec /bin/bash /opt/beerpassport-admin/apply-server-runtime-role.sh {{ Digest }} {{ SourceCommit }}"
if command != [expected]:
    raise SystemExit("SSM runtime-role document must pass the raw digest and source commit")

with open(sys.argv[2], encoding="utf-8") as source:
    installer = json.load(source)
commands = installer["mainSteps"][0]["inputs"]["runCommand"]
script = "\n".join(commands)
if "e5202ef3d24d3d3c0687f709533f6c33e1a9bb8b/scripts/apply-server-runtime-role.sh" not in script:
    raise SystemExit("SSM installer must fetch the reviewed helper from its fixed source commit")
if "9f9f31bb6b612061be5e258ab3f025c9f55c0fabdf6098c5905148395b06e332" not in script:
    raise SystemExit("SSM installer must verify the reviewed helper checksum")
if "/opt/beerpassport-admin/apply-server-runtime-role.sh" not in script:
    raise SystemExit("SSM installer must install the helper to its fixed host path")
PY
grep -Fq 'home + "/apply-server-runtime-role.sh"' "$repo/scripts/coordinate-host.py" || {
  echo "Coordinator must apply the pinned role after migration" >&2
  exit 1
}
echo "PASS: runtime-role SSM argument contract and document version"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
mkdir -p "$tmp/bin" "$tmp/host/docs/ci-cd" "$tmp/home"
cp "$source_script" "$tmp/host/apply-server-runtime-role.sh"
cp "$repo/scripts/require-release-lock.sh" "$tmp/host/require-release-lock.sh"
script="$tmp/host/apply-server-runtime-role.sh"
cp "$repo/docs/ci-cd/server-runtime-role-bootstrap.sql" "$repo/docs/ci-cd/server-runtime-role.sql" \
  "$repo/docs/ci-cd/verify-server-runtime-role.sql" "$tmp/host/docs/ci-cd/"

cat > "$tmp/bin/stat" <<'MOCK'
#!/usr/bin/env bash
case "${@: -1}" in
  */migration.env|*/server.env) echo 0:600 ;;
  *.sql) echo 0:644 ;;
  *) echo 0:755 ;;
esac
MOCK
cat > "$tmp/bin/docker" <<'MOCK'
#!/usr/bin/env bash
set -eu
case "$1" in
  pull) exit 0 ;;
  image) [[ "${2:-}" == inspect ]] || exit 2; echo "$MOCK_COMMIT" ;;
  exec)
    input="$(cat)"
    [[ "$*" == "exec --interactive beerpassport-postgres-1 psql -X -q -w -h /var/run/postgresql -U postgres -d beerpassport -v ON_ERROR_STOP=1 -v VERBOSITY=sqlstate -f -" ]] || exit 2
    [[ "$input" == *"GRANT SELECT, INSERT ON TABLE public.api_keys"* ]] || exit 3
    echo grant >> "$MOCK_STATE/order"
    [[ "$MOCK_FAIL" != grant ]] || {
      echo 'psql:<stdin>:16: ERROR:  42501' >&2
      echo 'DATABASE_URL=must-not-appear' >&2
      exit 5
    }
    [[ "$MOCK_FAIL" != command ]] || { echo 'Docker failed: DATABASE_URL=must-not-appear' >&2; exit 5; }
    ;;
  run)
    input="$(cat)"
    [[ "$*" == *"--network beerpassport-backend"* && "$*" == *"--schema prisma/schema.prisma"* ]] || exit 2
    [[ "$*" == *"--env-file $MOCK_SERVER_ENV"* ]] || exit 2
    [[ -f "$MOCK_STATE/order" ]] && grep -qx grant "$MOCK_STATE/order" || exit 4
    [[ "$input" == *'DO $verify$'* ]] || exit 3
    echo verify >> "$MOCK_STATE/order"
    [[ "$MOCK_FAIL" != verify ]] || { echo 'DATABASE_URL=never-log-this' >&2; exit 5; }
    ;;
  *) echo "unexpected Docker invocation" >&2; exit 2 ;;
esac
MOCK
cat > "$tmp/bin/flock" <<'MOCK'
#!/usr/bin/env bash
exit 0
MOCK
cat > "$tmp/bin/ecr-login" <<'MOCK'
#!/usr/bin/env bash
echo login >> "$MOCK_STATE/order"
MOCK
  chmod +x "$tmp/bin/"*
cp "$tmp/bin/ecr-login" "$tmp/host/ecr-login.py"
chmod +x "$tmp/host/ecr-login.py"

write_env() {
  printf 'DATABASE_URL=postgresql://migration_user:disposable@beerpassport-postgres-1:5432/beerpassport?schema=public\n' > "$tmp/migration.env"
  cat > "$tmp/server.env" <<'ENV'
DATABASE_URL=postgresql://beerpassport_server_runtime:disposable@beerpassport-postgres-1:5432/beerpassport?schema=public
FIREBASE_TYPE=service_account
FIREBASE_PROJECT_ID=test
FIREBASE_PRIVATE_KEY=\nprivate\n
ENV
  chmod 600 "$tmp/migration.env" "$tmp/server.env"
}

run_case() {
  local failure="$1" commit_label="$2" rc=0
  rm -f "$tmp/state/order"
  PATH="$tmp/bin:$PATH" \
    BP_MIGRATION_ENV_FILE="$tmp/migration.env" BP_SERVER_ENV_FILE="$tmp/server.env" \
    BP_MIGRATION_HOME="$tmp/home" MOCK_STATE="$tmp/state" \
    MOCK_SERVER_ENV="$tmp/server.env" \
    MOCK_COMMIT="$commit_label" MOCK_FAIL="$failure" \
    locked "$script" sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa \
      bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb >"$tmp/output" 2>&1 || rc=$?
  echo "$rc"
}

write_env
mkdir -p "$tmp/state"
[[ "$(run_case "" bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb)" -eq 0 ]] || { cat "$tmp/output" >&2; exit 1; }
[[ "$(cat "$tmp/state/order")" == $'login\ngrant\nverify' ]]
echo "PASS: pinned grants apply before runtime-role verification"

if [[ "$(run_case verify bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb)" -eq 0 ]]; then echo "FAIL: failed privilege verifier was accepted" >&2; exit 1; fi
grep -q 'privilege verification failed' "$tmp/output"
if grep -q 'never-log-this' "$tmp/output"; then echo "FAIL: raw verifier output leaked" >&2; exit 1; fi
echo "PASS: verifier failure blocks deploy and hides command output"

if [[ "$(run_case grant bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb)" -eq 0 ]]; then echo "FAIL: failed grant was accepted" >&2; exit 1; fi
grep -q 'grants failed (SQLSTATE 42501)' "$tmp/output"
if grep -q 'must-not-appear' "$tmp/output"; then echo "FAIL: raw grant output leaked" >&2; exit 1; fi
[[ "$(cat "$tmp/state/order")" == $'login\ngrant' ]]
echo "PASS: grant failures expose only a recognized SQLSTATE"

if [[ "$(run_case command bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb)" -eq 0 ]]; then echo "FAIL: Docker command failure was accepted" >&2; exit 1; fi
grep -qx 'Reviewed server runtime database grants failed' "$tmp/output"
if grep -q 'must-not-appear' "$tmp/output"; then echo "FAIL: raw Docker output leaked" >&2; exit 1; fi
echo "PASS: command failures without a SQLSTATE suppress raw output"

if [[ "$(run_case "" cccccccccccccccccccccccccccccccccccccccc)" -eq 0 ]]; then echo "FAIL: mismatched migration image source was accepted" >&2; exit 1; fi
echo "PASS: migration image commit must match reviewed source"

echo "tampered" >> "$tmp/host/docs/ci-cd/server-runtime-role.sql"
if [[ "$(run_case "" bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb)" -eq 0 ]]; then echo "FAIL: modified pinned grants were accepted" >&2; exit 1; fi
echo "PASS: SQL checksum drift is rejected"
