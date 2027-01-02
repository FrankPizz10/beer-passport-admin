# Sourced by host mutation helpers. Only the coordinator may hold descriptor 8.
release_lock="${BP_RELEASE_LOCK_PATH:-/opt/beerpassport-admin/production-release.lock}"
if [ ! -e /proc/$$/fd/8 ] || [ "$(readlink /proc/$$/fd/8)" != "$release_lock" ] || ! flock -n 8; then
  echo "A coordinated production release lock is required" >&2
  exit 1
fi
