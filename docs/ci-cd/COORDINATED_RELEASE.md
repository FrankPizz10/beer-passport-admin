# Coordinated BeerPassport app-server release (not yet enabled)

The coordinated workflow now targets the user-facing BeerPassport app server in a dedicated Docker container. It does **not** redeploy the separate `beerpassport-admin-api` container. It remains opt-in and must stay disabled until the reviewed code, AWS setup, production prerequisites, and non-production rehearsal below are complete. Do not set `BP_COORDINATED_RELEASE_ENABLED=true` yet.

## Verified design

- Server source: `FrankPizz10/beer-passport-server`, current `release/2.0` head at review time `819f002fe98f486759ab55e9f2d2ef3929bdc70f`.
- Server image: immutable `149290600858.dkr.ecr.us-east-1.amazonaws.com/beerpassport-server-api@sha256:…`, built and attested by `.github/workflows/publish-server-image.yml` from `release/2.0`.
- Production host: Lightsail instance `beerpassport-prod`; PostgreSQL container `beerpassport-postgres-1`; shared Docker network `beerpassport-backend`.
- App server: `beerpassport-server`, listens on `3000`, and `GET /health` reports `{ "ok": true, "db": "ok" }` only after a PostgreSQL `SELECT 1` succeeds.
- Admin API: stays on `127.0.0.1:4100` and retains its existing Caddy route.
- Public API: `api.beer-passport.com` is the app API hostname. Caddy proxies it to `127.0.0.1:3000`; the apex `beer-passport.com` remains on the existing frontend load balancer.
- Caddy host file: `/etc/beerpassport/caddy/Caddyfile`, mounted read-only inside `beerpassport-caddy` at `/etc/caddy/Caddyfile`. The deploy script updates the host file in place, validates and reloads Caddy, and restores the previous file and server container if a deployment check fails.

## Hard blockers verified before this change

- Production currently has no `/etc/beerpassport/secrets/server.env` and no dedicated `beerpassport_server_runtime` PostgreSQL role.
- The `prod/beerpassport/server` Secrets Manager value expected by the currently published app image is absent. `prod/beerpassport/backend-2026` contains `DATABASE_URL_COLLECTION_ADMIN_WRITE`; that credential is for another purpose and must never be reused for the app server.
- The currently published image from `819f002` still expects the absent Secrets Manager value. The `BeerPassportCheckServerRuntime` preflight deliberately fails for it. A reviewed server runtime change must be merged to `release/2.0`, then both server and migration images must be rebuilt and attested from that exact new head.
- Route 53 currently has no `api.beer-passport.com` record. The workflow checks that the name resolves to `52.6.11.3` before it runs migrations. Create that A record only through the separately approved production DNS change process.
- No non-production host/database rehearsal has demonstrated this new app-container workflow. The existing admin API coordinated workflow was not evidence that the app server was deployed.

These conditions are release blockers. The workflow and scripts are not a substitute for the required runtime role, secret file, DNS, SSM documents/permissions, or rehearsal. The workflow must remain disabled until they are all verified.

## Required one-time setup (outside this PR, separately approved)

1. Merge the server runtime-environment change to `release/2.0`. Publish **both** the migration image and app image from the same exact current branch head. Approve their protected publisher environments, then confirm SLSA attestations bind both digests to that source commit, branch, and fixed workflow.
2. Create the dedicated database runtime identity through the approved database bootstrap process. It must not be a migration or admin collection-writer identity. Grant only the database/schema/table privileges approved for the app’s required operations. The exact runtime URL belongs in the host env file; never use `DATABASE_URL_COLLECTION_ADMIN_WRITE`.
3. Provision `/etc/beerpassport/secrets/server.env` as root-owned mode `0600`, containing `DATABASE_URL` for `beerpassport_server_runtime` at `beerpassport-postgres-1:5432/beerpassport` and all required Firebase service-account values. The `FIREBASE_PRIVATE_KEY` must be a single-line value with escaped `\\n` sequences; the app converts those back to newlines. Do not print values in command output or CI logs.
4. Install the reviewed files root-owned under `/opt/beerpassport-admin`: `scripts/check-server-runtime.sh`, `scripts/deploy-server.sh`, `scripts/ecr-login.py`, and `docs/ci-cd/Caddyfile.production` as `Caddyfile.production`. Preserve the existing admin deployment and rollback scripts.
5. Install `docs/ci-cd/ssm-check-server-runtime-document.json` as `BeerPassportCheckServerRuntime` version 1 and `docs/ci-cd/ssm-deploy-server-document.json` as `BeerPassportDeployServer` version 1. Preserve `BeerPassportMigrateAdmin` version 1 and `BeerPassportDeployAdmin` version 2. Restrict `ssm:SendCommand` to these fixed documents and the one production managed node; do not grant arbitrary `AWS-RunShellScript` access.
6. Extend the deployment role only after review to send the fixed migration/preflight/server documents and read the required snapshot metadata. Grant the host pull identity only `ecr:GetAuthorizationToken` plus `ecr:BatchCheckLayerAvailability`, `ecr:BatchGetImage`, and `ecr:GetDownloadUrlForLayer` on `beerpassport-server-api` (and the corresponding existing migration-image read access). No AWS policy is changed by this PR.
7. Add the Route 53 A record `api.beer-passport.com -> 52.6.11.3` through the approved DNS change. Verify public DNS has converged before dispatch. No DNS change is made by this PR.
8. Configure and verify the protected `production` environment with the required reviewer and no administrator bypass. Set `BP_AUTO_DEPLOY_ENABLED` to false before coordinated production releases. Keep `BP_COORDINATED_RELEASE_ENABLED` unset/false until the rehearsal passes.
9. Rehearse deployment and rollback on disposable infrastructure. A Lightsail snapshot alone does not establish that PostgreSQL restore or application rollback is safe.

## Release sequence

The workflow is manually dispatched from `master` in `beer-passport-admin`. It accepts the exact current server source commit, the attested migration image digest, the attested app image digest, and a production snapshot name. After the `production` environment reviewer approves, it:

1. Fails if legacy automatic admin-image deployment is enabled, the production reviewer rule is missing, an input is malformed, or the supplied source commit is not the current `release/2.0` head.
2. Verifies both image attestations against the exact server commit, branch, and fixed workflow; verifies both ECR digests; and checks that the named `beerpassport-prod` snapshot is `available` and less than 24 hours old.
3. Sends `BeerPassportCheckServerRuntime` before any migration. The check refuses to continue unless the root-only env file has the dedicated server database role/target and required Firebase keys, the exact image label matches the source commit, the image accepts host-provided runtime configuration, Caddy is running, the current host Caddyfile is either the reviewed admin-only baseline or the reviewed two-route config, both current and proposed Caddy configurations validate, and an actual Prisma `SELECT 1` authenticates to PostgreSQL. Error output does not include connection strings or secret values.
4. Requires public DNS for `api.beer-passport.com` to resolve to `52.6.11.3`, and rechecks snapshot availability and age immediately before migration.
5. Runs `BeerPassportMigrateAdmin` and waits for `Success`; only then it runs `BeerPassportDeployServer` with the attested server digest and source commit. The deploy script verifies the image label, starts `beerpassport-server` on the shared network with a loopback-only port binding, waits for DB-backed `/health`, validates/reloads Caddy, and confirms the PostgreSQL, admin API, and Caddy services remain healthy. Failures restore the prior app container and Caddy file when present.
6. From the GitHub-hosted runner, checks `https://api.beer-passport.com/health` for `{ "ok": true, "db": "ok" }` and checks the existing admin API health route.

A failed or timed-out migration is not safe to retry blindly. Inspect its SSM invocation and Prisma ledger first; do not edit migration history manually. If migration succeeds but server deployment fails, keep the schema compatible with the prior app, preserve the previous server container, and choose a reviewed recovery or forward fix. The workflow does not reverse migrations, deploy the admin image, modify mobile clients, or change DNS.
