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

## Admin development lifecycle

- Use `./bp status`, `./bp doctor`, and `./bp services` for supported local
  workspace and bounded listener diagnostics. A busy port proves only that a
  listener answered; do not infer service identity or health from it.
- Resolve the Admin runtime once with `./bp runtime admin`, then use
  `./bp exec admin -- <command>` for commands that need the pinned runtime.
  For a non-default checkout, set `BP_ADMIN_ROOT` to its absolute path on both
  commands. Runtime selection uses the repository's numeric `.nvmrc` and any
  exact npm pin declared in `package.json`; it does not install runtimes or
  alter global PATH. If an npm pin is absent, record npm as unpinned rather
  than inferring a version.
- Reuse existing shared Postgres and Auth Emulator services. Before
  `./bp up admin`, inspect status, service listeners, and the CLI prerequisites.
  `bp up admin` starts the Admin launcher only after the required local
  listeners are present. Do not start, restart, or shut down shared services
  unless separately assigned and ownership is established. Never use local
  tooling against production.
- Use `./bp check admin` for the focused local lint, format, test, and build
  checks. It stops at the first failure and does not replace Admin CI gates.
  Use direct commands only for narrower checks or operations without a `bp`
  equivalent, and record why.
- Before publication, inspect the current `master` head and relevant open PRs,
  confirm scope and overlap, review the complete diff, run applicable focused
  and broader checks, and verify remote branch and CI state. Preserve unrelated
  work. Keep Prisma schema ownership and migration safeguards intact, preserve
  dependency resolution and lockfiles, and follow production access
  restrictions.

## Startup and recovery

From the hub use `./bp status` and `./bp doctor` for supported local startup checks; set `BP_ADMIN_ROOT` if the checkout is non-default. Follow the agent execution lifecycle in the hub `docs/ENGINEERING_WORKFLOW.md` and exact syntax in `docs/cli.md`. Inspect existing work and PR overlap, and verify remote state separately before publishing. Use direct commands for targeted checks or unsupported operations and record the reason.

Request scoped recovery for the failed operation when available. Continue independent work and required validation while reporting progress. Finish authorized PR delivery or report the exact unresolved dependency, attempted recovery, remaining work and minimum action needed. Preserve other checkouts, running services and user changes.
