# Artwork inventory CI coverage

The artwork inventory scanner checks are included in `.github/workflows/ci.yml` in the API server job. Changes under `scripts/` classify as backend changes. The step byte-compiles the scanner and runs its unit tests; local Ruff checks remain separate.
