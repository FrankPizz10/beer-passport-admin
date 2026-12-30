# Artwork assignments

Owners can create drafts from a version page. The asset supplies the role and
the server validates target compatibility, eligibility and integrity. Catalog
search uses the existing admin catalog lists. Avatar IDs and global slots
follow the curated server contract. Placement fields override slot defaults.
Scene assignments support a normalized focal point and scrim. Glassware
supports foreground anchor and scale (0.7–1.3). Every role supports matte.
Unset fields are omitted so the server supplies its defaults. Changing the
selected target or artwork context clears the editor placement. Existing
assignment placement and history remain unchanged.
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
available.

## Explicit withdrawal and rollback

On the version page, owners can review a published assignment for withdrawal
or a retired assignment for rollback. Rollback is offered when the asset is
approved and the version is approved or superseded. The server verifies
eligibility and integrity before rollback.

Review reads the assignment and the current published pin for its exact target
and role. Confirmation shows both pins, their versions and placement, and the
consequences. Withdrawal retires the published assignment and preserves its
references. Saved avatar selections remain stored. Rollback republishes the
historical assignment and retires the current pin, if any, while preserving
the historical record.

Rollback sends the authoritative current ID or confirmed null as
`expectedCurrentId`. Withdrawal accepts only the assignment ID and the
server checks its published status. After an action, the page reloads the
assignment, current pin and history. A conflict requires renewed review.
Timeouts and other uncertain outcomes require inspection before another
attempt. Failed lookups keep confirmation disabled. Mutations are never
retried automatically. Admins retain read-only access to history.
