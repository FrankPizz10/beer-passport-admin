# BeerPassport admin agent instructions

Follow the project hub (FrankPizz10/beer-passport-project) AGENTS.md and launch guidance. Use a feature branch based on `master`. Frank reviews and merges. Production operations require separate approval.

## Startup and recovery

From the project hub run `python3 scripts/startup.py admin --root /absolute/path/to/checkout` with the actual checkout path, or use equivalent Git and GitHub checks. See hub `issues/017-agent-startup.md`. Inspect existing work and PR overlap. Use `--local` for offline evidence. Verify remote state separately before publishing.

Request scoped recovery for the failed operation when available. Continue independent work and required validation while reporting progress. Finish authorized PR delivery or report the exact unresolved dependency, attempted recovery, remaining work and minimum action needed. Preserve other checkouts, running services and user changes.
