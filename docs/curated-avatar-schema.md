# Curated avatar schema mirror

The server owns the canonical Prisma models, migrations, catalog seeds,
publication constraints and selection triggers. Admin mirrors the models in
`server/prisma/schema.prisma` and generates its Prisma 7 client independently.
Verify the pinned schema using `bash server/scripts/check-schema-drift.sh`.
Add `--source` to compare against the immutable public Server revision.

## D6 integration requirement

When a published avatar assignment is withdrawn, retain the user's saved
selection, display the default avatar, and never expose withdrawn artwork.
Implement this behavior in the D6 resolver integration; the schema mirror
does not implement runtime resolution.
