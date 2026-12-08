# BeerPassport Admin

BeerPassport admin site (React client) and admin API (Express + Prisma,
under `server/`). See `docs/DEPLOYMENT_RUNBOOK.md` for runtime configuration
and deployment, and `docs/ANALYTICS.md` for the read-only product-analytics
dashboard.

## Local development with the shared services

The admin app can reuse the local PostgreSQL and Firebase Auth Emulator used by
the mobile app. It does not start or modify the shared Docker services.

Prerequisites:

- Node 26 (`nvm use` reads `.nvmrc`).
- The shared backend Compose stack running from
  `Backend/beer-passport-server/docker-compose.local.yml` in the project
  checkout. It provides PostgreSQL on `127.0.0.1:54329` and the API on
  `127.0.0.1:3000`.
- Firebase Auth Emulator running on `127.0.0.1:9099` for project
  `beerpassport-b31d8` (the mobile app's `npm run ios:simulator` starts it).
- Root `.env` populated with the Firebase web config values. These are public
  client identifiers; do not put service-account credentials there.

Install dependencies once, then start the admin client and API together:

```bash
nvm use
npm ci
npm ci --prefix server
npm run dev:local
```

Open <http://localhost:3001>. The local runner connects the admin API to the
shared development database, points Firebase Admin and the browser client at
the same Auth Emulator, and uses the synthetic `local-alex` profile as the
local owner. Sign in as `alex@beerpassport.test` with the local emulator
password `LocalBeerPassport123!`. The admin client uses port 3001 because the
shared BeerPassport API already occupies port 3000; the admin API listens on
4100 and allows CORS from the client origin. Both local processes bind to
loopback. The runner refuses to continue if the shared PostgreSQL or Auth
Emulator is unavailable, or if the required Firebase web config is missing.

The local runner leaves admin write-connection URLs unset, so features that
require dedicated writer credentials stay disabled. Press Ctrl+C to stop the
admin client and API; shared Docker services and the Auth Emulator stay up.
