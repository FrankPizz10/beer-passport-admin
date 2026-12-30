# Artwork assignments

Owners can create drafts from a version page. The asset supplies the role and
the server validates ownership, target compatibility and eligibility. Catalog
search uses the existing admin catalog lists. Avatar IDs and global slots
follow the curated server contract. Placement fields override slot defaults.
Assignment events are read from the canonical assignment detail endpoint.
Admins can inspect assignments and events without write controls.

## Publication dependency

The current server review API exposes assignment detail by ID and lists
assignments by asset or version. It has no way to establish the current
published assignment for a typed target and role across all assets. An empty
asset or version list cannot establish the absence of a published pin.
Publication and replacement are therefore unavailable in this UI.

Propose a separate server PR adding an admin-readable, bounded lookup such as
`GET /admin/artwork/assignments/current?targetType=beer&targetId=12&role=scene`.
Register the static route before the assignment-ID route. Validate the typed
target and role, query the exact target and role with published status, and
return an explicit nullable assignment including asset ID, version ID and
version number. Cover each target type, invalid combinations, authorization,
and both empty and occupied slots in server tests. Never infer an empty slot
from an error. Preserve the existing publish transaction and its
`expectedCurrentId` conflict check.

Once available, the admin can show the authoritative current and proposed
pins, require confirmation, and send the current assignment ID or an
authoritatively confirmed null to the publish endpoint. A conflict requires
a fresh lookup and a new confirmation. An uncertain result requires inspection
before any further attempt. Publication must never retry automatically.
