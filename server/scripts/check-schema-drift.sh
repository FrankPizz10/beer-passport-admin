#!/bin/bash
# Verify the vendored schema without machine-specific paths.
set -euo pipefail
HERE="$(cd "$(dirname "$0")/.." && pwd)"
case "${1:-}" in
  ""|--source) ;;
  *) echo 'Usage: bash scripts/check-schema-drift.sh [--source]' >&2; exit 2 ;;
esac
[ "$#" -le 1 ] || { echo 'Too many arguments' >&2; exit 2; }
node "$HERE/scripts/verify-prisma-schema.cjs"
if [ "${1:-}" = "--source" ]; then
  node "$HERE/scripts/verify-prisma-source.cjs"
fi
