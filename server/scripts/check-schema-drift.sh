#!/bin/bash
# Compare the pinned schema to a supplied reviewed Server schema.
set -euo pipefail
HERE="$(cd "$(dirname "$0")/.." && pwd)"
CANONICAL="${1:-${CANONICAL_SCHEMA:-}}"
if [ -z "$CANONICAL" ] || [ ! -f "$CANONICAL" ]; then
  echo 'Usage: bash scripts/check-schema-drift.sh /path/to/canonical/schema.prisma' >&2
  exit 2
fi
node "$HERE/scripts/verify-prisma-schema.cjs"
cmp "$CANONICAL" "$HERE/prisma/schema.prisma"
echo 'Admin schema matches the supplied Server schema.'
