# Artwork policy registration and ingestion

Owners can open **Artwork Library → Register policy or ingest artwork**. Granted
admins retain read-only library and preview access. The server independently
checks owner access on each mutation.

## Register and inspect

Enter the lowercase SHA-256 of the independently reviewed document. The server
selects that document from its deployment-pinned registry. The digest covers
the UTF-8 JSON.stringify representation of the parsed document, as specified in
the server's artwork-review-api.md. It is distinct from the registry file pin.
Unknown digests and unconfigured registries fail closed. A registered policy
can also be inspected by ID. The interface cannot submit policy documents or
grant review authority.

## Prepare and submit

Use the existing artwork inventory scanner and its v1 manifest. The scanner
does not independently establish rights or approval. The manifest must already
contain the independently reviewed assertions and match the registered
identity's role, provenance, rights, slot, variant and master hash. Owner
confirmation remains labeled owner-confirmed. Choose one original master for
each variant required by the policy. PNG, JPEG and WebP are supported, with a
16 MiB limit per master, 8192 pixels per side and 16,777,216 pixels per image.
The browser checks the manifest and file hashes before encoding. The server
remains authoritative for image decoding, dimensions, transparency, integrity
and policy validation.

Submission creates a draft or returns a reused version. Inspect the linked
asset or version in the library. No approval, assignment or publication occurs.

## Uncertain outcomes

A timeout, contention or connection failure can leave a draft or an in-flight
request. Check the library before enabling a manual retry. If a matching
version exists, inspect it. An empty check cannot prove an earlier request has
finished. The server performs its own locked reuse and integrity checks.
The interface never automatically retries ingestion or persists master bytes.
