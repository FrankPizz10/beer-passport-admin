# Artwork assignments

Owners can create drafts from a version page. The asset supplies the role and
the server validates target compatibility, eligibility and integrity. Catalog
search uses the existing admin catalog lists. Avatar IDs and global slots
follow the curated server contract. Placement fields override slot defaults.
Admins can inspect assignments and ordered events without write controls.

## Explicit publication

On the version page, an owner can review a draft after its asset and version
are approved (a superseded version is also eligible). The review reads the
assignment by ID and resolves its typed target and role. The authenticated
`GET /admin/artwork/assignments/current` lookup searches across assets.
The confirmation displays the current and proposed artwork, versions, target,
role and placement. Only a successful response with `current: null` establishes
an empty slot.

The owner explicitly confirms publication. The request sends the lookup's ID
or confirmed null as `expectedCurrentId`. A conflict reloads the pin and
requires renewed review. A timeout or other uncertain result triggers
authoritative inspection and a page refresh before another review can be
confirmed. Failed inspection keeps publication locked. Publication is never
retried automatically. Assignment history and historical references remain
available. Withdrawal and rollback are outside this interface.
