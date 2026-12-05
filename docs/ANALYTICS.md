# Analytics (admin dashboard)

Read-only product analytics for the mobile app, served by the admin
API from the Google Analytics Data API (GA4). The admin site shows
aggregate counts and trends for the mobile P0.11 event taxonomy —
nothing else, and nothing per user.

## Architecture

```
Admin browser ── GET /admin-api/v1/admin/analytics/summary?days=30
      │            (Firebase ID token; shared admin auth middleware)
      ▼
Admin API (Express) ── routes/analytics.ts ── analyticsCore.ts
      │                (range validation, 15-minute in-memory cache,
      │                 aggregate mapping, allowlist enforcement)
      ▼
@google-analytics/data (BetaAnalyticsDataClient)
      │  service-account credential: the SAME Firebase service
      │  account the API already uses for Firebase Admin
      │  (FIREBASE_CLIENT_EMAIL / FIREBASE_PRIVATE_KEY), or
      │  Application Default Credentials via
      │  GOOGLE_APPLICATION_CREDENTIALS
      ▼
Google Analytics Data API ── GA4 property (beerpassport-b31d8)
```

The browser never talks to Google directly and never sees a
credential. The API only ever requests `eventCount` broken down by
`eventName`, `date`, and the four approved event parameters below.
No BigQuery export, no GA4 360, no paid feature, no new data
collection: the mobile app already collects these events (mobile
P0.11); this dashboard only reads them back.

## Permissions

- The route lives under `/admin-api/v1`, behind the shared
  `decodeAdminToken` middleware: a valid Firebase ID token, a
  current admin grant (owner UID or `admin_access_grants` row), and
  an existing app profile are all required. Unauthenticated → 401,
  ungranted → 403.
- Both admin roles (`owner` and `admin`) may read Analytics. The
  dashboard shows aggregate product behavior, strictly less
  sensitive than the Users pages admins already read. Precedent
  considered: `GET /admin/overview` (database table counts) is
  owner-only; that endpoint exposes database internals, this one
  does not. Tightening Analytics to owner-only is a one-line change
  (add the `ownerOnly` guard from `routes/admin.ts` to
  `routes/analytics.ts`, hide the nav item for non-owners in
  `AdminLayout.tsx`, and extend `routes/analytics.test.ts`).
- The `beerpassport_admin_viewer` database role is unrelated: it is
  a SELECT-only Postgres role for the API's database connections.
  The Analytics route never touches Postgres, so that role neither
  grants nor restricts access here.
- The client hides nothing as enforcement: the nav item is shown to
  every admitted admin because every admitted admin may read the
  route. The API is the boundary.

## Setup (owner steps — nothing here is done by this PR)

Live data is blocked until Frank performs these steps. Until then
the route answers 503 `analytics_not_configured` and the page
renders the setup state; nothing else is affected.

1. **Find the GA4 property id.** In Google Analytics, open Admin →
   Property settings for the `beerpassport-b31d8` property. The
   numeric property id is shown at the top. (It is NOT the
   `G-XXXXXXX` measurement id in the Firebase web config; the Data
   API needs the numeric id.)
2. **Enable the Analytics Data API** in the Google Cloud project
   behind the Firebase project (APIs & Services → Enable APIs →
   "Google Analytics Data API"). The API itself is free; it is
   metered by the quotas below, not billed.
3. **Grant the API service account Viewer on the property.** In
   Google Analytics, Admin → Property access management → add the
   service-account email from `FIREBASE_CLIENT_EMAIL` (the same
   account the admin API already uses for Firebase Admin) with the
   **Viewer** role. Viewer is read-only; do not grant Editor or
   Administrator. No service-account key file is created or shared.
4. **Register the event parameters as custom dimensions** (Admin →
   Custom definitions → Create custom dimension, scope **Event**):
   `screen_name`, `method`, `source`, `target`. The Data API can
   only break events down by a parameter once it is registered, and
   registration is **not retroactive**: breakdowns only accumulate
   from the registration date. Until a dimension is registered, its
   breakdown is reported as unavailable on the page (totals still
   work).
5. **Set `GA4_PROPERTY_ID`** in the API server environment
   (numeric property id from step 1) and restart the API. No other
   new variable is needed: the credential comes from the existing
   `FIREBASE_*` variables (or `GOOGLE_APPLICATION_CREDENTIALS` if
   the deployment uses that instead).
6. **Verify** (from a machine that can reach the API):
   ```
   curl -H "Authorization: Bearer <admin-id-token>" \
     "https://admin-api.beer-passport.com/admin-api/v1/admin/analytics/summary?days=7"
   ```
   Expect HTTP 200 with `totals`, `daily`, and `breakdowns`. Then
   open the admin site → Product → Analytics and confirm the same
   numbers render.
7. **Cross-check against mobile DebugView** (mobile
   `docs/analytics.md` "Validation"): with a rebuilt dev client and
   `EXPO_PUBLIC_ANALYTICS_ENABLED=true`, perform a sign-in, a beer
   log, and a search, confirm the events arrive in DebugView, then
   confirm the same events appear in this dashboard the next day
   (GA4 processing lag — see "Freshness" below).

## Event and dimension mapping

The mobile taxonomy (beer-passport `docs/analytics.md`,
`analytics/events.ts`). The dashboard reports exactly these
events; no others are requested or displayed.

| Event | Breakdown dimension | Values |
| --- | --- | --- |
| `screen_view` | `screen_name` (`customEvent:screen_name`) | The 18 mobile route names (Login, Home, Beer, …) |
| `login` | `method` (`customEvent:method`) | `password`, `google`, `apple` |
| `sign_up` | `method` (`customEvent:method`) | `password`, `google`, `apple` |
| `profile_completed` | — (count only) | — |
| `beer_logged` | `source` (`customEvent:source`) | `beer_screen`, `search`, `collection` |
| `beer_unlogged` | `source` (`customEvent:source`) | `beer_screen`, `search`, `collection` |
| `collection_created` | — (count only) | — |
| `friend_request_sent` | — (count only) | — |
| `search_performed` | — (count only) | — |
| `share_opened` | `target` (`customEvent:target`) | `beer`, `collection` |
| `version_gate_blocked` | — (count only) | — |
| `version_gate_dismissed` | — (count only) | — |

Notes:

- `collection_created` is defined in the mobile taxonomy but
  unwired there (no collection-creation UI exists in the app yet),
  so expect zero until the mobile app wires it.
- The daily trend is `eventCount` by `eventName` × `date`.
- The `date` dimension is a GA4 date (`YYYYMMDD`) in the property
  timezone; the API maps it to `YYYY-MM-DD` for display.

## Privacy boundaries

- Only aggregates leave the server: counts by event, date, and the
  approved dimensions above. The request layer (`analyticsCore.ts`)
  only ever asks for `eventCount`; the mappers drop any row whose
  event or dimension value is not in the closed allowlists, so an
  unexpected upstream row can never reach the browser.
- Never displayed or requested: emails, names/usernames, Firebase
  UIDs, tokens, free-text search queries, beer/brewery/collection
  names, raw payloads, location, or any per-user dimension.
- The dashboard is read-only: no control mutates Firebase,
  analytics settings, users, or events.
- The mobile consent position is unchanged (mobile
  `docs/analytics.md` "Consent"): no in-app consent prompt exists
  yet; collection is limited to anonymous, non-identifying events.
  A consent prompt / privacy-policy update remains an owner
  decision before store submission.

## Cost and quotas

GA4 standard (free) property, Analytics Data API quotas (Google's
published limits):

- 200,000 tokens per property per day; 40,000 per hour; 14,000 per
  project per property per hour; 10 concurrent requests. Most
  requests cost under 10 tokens.
- This dashboard makes 7 `runReport` calls per uncached load (1
  totals + 6 breakdowns) and caches each range for 15 minutes
  server-side, so even heavy admin use stays orders of magnitude
  below quota. A 429 `RESOURCE_EXHAUSTED` from Google surfaces as
  the generic 503 "temporarily unavailable" state; wait and retry.
- No billing change, no BigQuery export, no GA4 360.

## Freshness, timezone, sampling

- **Freshness:** GA4 standard processing can lag 24–48 hours; the
  most recent day is usually partial. The page labels this on
  every render (`meta.dataFreshness`).
- **Timezone:** dates are in the GA4 property timezone, as
  reported by GA4. The page states this explicitly; the admin
  site does not convert dates.
- **Sampling:** standard properties can return sampled data on
  very large reports. This dashboard's reports are small
  aggregates and are not expected to sample; if a response ever
  reports sampling, the API does not hide it — treat a sampled
  response as approximate and note it in any decision that uses
  the numbers.

## API reference

`GET /admin-api/v1/admin/analytics/summary?days=7|30|90`
(default 30). Auth: admin API token (see "Permissions").

- 200 — `{ period: { days, startDate, endDate }, totals: [{ event, count }], daily: [{ date, event, count }], breakdowns: [{ event, param, rows: [{ value, count }] }], meta: { timezone, dataFreshness, breakdownsUnavailable: [{ event, reason }] } }`
- 400 — `days` outside `7 | 30 | 90`.
- 401 / 403 — unauthenticated / not an admin (shared middleware).
- 503 `analytics_not_configured` — no `GA4_PROPERTY_ID` or no
  Google credential on the server (setup steps above).
- 503 `service_unavailable` — the Data API call failed upstream
  (including quota exhaustion); retry later.

## Tests

- Server: `server/src/analyticsCore.test.ts` (range parsing,
  request shapes, mapping, allowlist dropping) and
  `server/src/routes/analytics.test.ts` (route contract: mapping,
  400/503s, breakdown degradation, caching, poisoned-row privacy).
  The route tests mount the router on a bare Express app because
  this VM cannot download the Prisma query engine, so any test
  importing `app.ts` fails at load there (pre-existing; the same
  failure hits `adminAccess.test.ts` on the untouched base). CI,
  which runs `prisma generate`, runs the same files unchanged.
  Authorization itself is covered by
  `server/src/middleware/decodeAdminToken.test.ts`.
- Client: `src/pages/AnalyticsPage.test.tsx` (loading, populated
  render, range refetch, empty, not-configured setup state, 403,
  generic error + retry, unavailable breakdowns).

## Manual verification (after setup)

1. `curl` the summary endpoint (step 6 above) for `days=7` and
   `days=90`; confirm 200 and sane totals.
2. Confirm `days=15` returns 400 and an unauthenticated request
   returns 401.
3. Temporarily unset `GA4_PROPERTY_ID` on a staging API (or point
   it at a property without access) and confirm the page shows the
   setup state, not an empty dashboard.
4. In GA4, confirm the four custom dimensions exist; if one is
   missing, confirm its breakdown shows "unavailable" while totals
   still render.
5. Compare a day's totals in this dashboard against the GA4 web
   UI's Events report for the same date; they should agree within
   processing lag.
