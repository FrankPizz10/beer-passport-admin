#!/bin/bash
# Compare against a supplied canonical server schema. Prisma 4 requires the
# admin datasource URL; the server supplies it through prisma.config.ts.
set -euo pipefail
HERE="$(cd "$(dirname "$0")/.." && pwd)"
CANONICAL="${1:-${CANONICAL_SCHEMA:-}}"
if [ -z "$CANONICAL" ] || [ ! -f "$CANONICAL" ]; then
  echo 'Usage: bash scripts/check-schema-drift.sh /path/to/canonical/schema.prisma' >&2
  exit 2
fi
python3 - "$CANONICAL" "$HERE/prisma/schema.prisma" <<'PY'
import difflib
import pathlib
import sys

def schema(path):
    text = pathlib.Path(path).read_text()
    marker = "generator client {"
    if text.count(marker) != 1:
        raise SystemExit(f"Invalid generator declaration in {path}")
    return text[text.index(marker):]

canonical, mirror = map(schema, sys.argv[1:])
admin_url = 'datasource db {\n  provider = "postgresql"\n  url      = env("DATABASE_URL")\n}'
server_url = 'datasource db {\n  provider = "postgresql"\n}'
if admin_url not in mirror:
    raise SystemExit("Admin datasource must declare the Prisma 4 URL")
mirror = mirror.replace(admin_url, server_url, 1)
if canonical != mirror:
    sys.stderr.writelines(difflib.unified_diff(canonical.splitlines(True), mirror.splitlines(True),
                                              fromfile="canonical", tofile="admin"))
    raise SystemExit(1)
print("Admin models and enums match the canonical server schema.")
PY
