# BeerPassport admin agent instructions

Follow the project hub (FrankPizz10/beer-passport-project) AGENTS.md and launch guidance. Use a feature branch based on `master`. Frank reviews and merges. Production operations require separate approval.

## Shared engineering workflow

Read the hub's `docs/ENGINEERING_WORKFLOW.md` for the engineering workflow and
`docs/cli.md` for authoritative `bp` syntax, side effects and ownership rules.
From the hub checkout, use `./bp status` and `./bp doctor` to inspect local
state, and `./bp check admin` for the local lint, format, test and build checks.
These checks do not replace all admin CI gates. Verify the installed CLI and
hub checkout before relying on documented commands.

Before using `./bp up admin`, inspect the documented prerequisites and local
service state. Never stop borrowed services or use local tooling against
production.

## Startup and recovery

From the project hub run `python3 scripts/startup.py admin --root /absolute/path/to/checkout` with the actual checkout path, or use equivalent Git and GitHub checks. See hub `issues/017-agent-startup.md`. Inspect existing work and PR overlap. Use `--local` for offline evidence. Verify remote state separately before publishing.

Request scoped recovery for the failed operation when available. Continue independent work and required validation while reporting progress. Finish authorized PR delivery or report the exact unresolved dependency, attempted recovery, remaining work and minimum action needed. Preserve other checkouts, running services and user changes.
