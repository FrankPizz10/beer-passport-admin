// Authorization integration coverage for the analytics endpoint
// through the PRODUCTION createApp wiring.
//
// What this file proves: GET /admin-api/v1/admin/analytics/summary
// built by the real createApp in app.ts — the auth middleware
// createApp applies to the /admin-api/v1 router before every route,
// and the analytics route mounted inside that router. Dependencies
// are the ones createApp accepts for tests: a stub Prisma, a fake
// token verifier, a fake findUserByUid, a fake resolveAdminAccess,
// and a fake GA4 analytics client. Nothing here recreates the
// middleware/router mount, and neither the auth middleware, app.ts,
// the analytics route, nor the analytics core is mocked — so this
// test fails if the analytics route is ever mounted outside the
// authenticated API router.
//
// Cases: no Authorization header → 401 with no analytics data and
// no GA4 calls; an authenticated user without an admin grant → 403
// with no analytics data and no GA4 calls; an authorized owner and
// an authorized admin each → 200 with aggregate results.
//
// The middleware+router composition test in
// server/src/routes/analyticsAuth.test.ts remains as the narrower
// harness; this file is the createApp-level coverage.
//
// VM-only module mocks: this dev VM cannot download the Prisma
// query engine (proxy-blocked), so the generated Prisma client is
// a stub whose namespace lacks Prisma.Sql / Prisma.InputJsonValue.
// Three route modules that createApp imports transitively pull in
// core modules using those types (routes/discoveryManifests and
// routes/catalogChanges via discoveryManifestCore, and
// routes/collectionAdmin via collectionAdmin), so importing the
// real createApp fails ts-jest compilation here. Those three
// UNRELATED routers are mocked below with empty Express routers —
// the minimal set that lets createApp load. The auth middleware,
// app.ts itself, the analytics router/core/client, ./db, and
// ./firebase are never mocked. In CI (which runs `prisma
// generate`) the same mocks simply keep this suite focused on the
// analytics mount; the mocked routers are covered by their own
// suites.
import request from 'supertest';
import { createApp } from './app';
import { Ga4ReportRequest } from './analyticsCore';

jest.mock('./routes/discoveryManifests', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const express = require('express');
  return { createDiscoveryManifestsRouter: () => express.Router() };
});
jest.mock('./routes/collectionAdmin', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const express = require('express');
  return { createCollectionAdminRouter: () => express.Router() };
});
jest.mock('./routes/catalogChanges', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const express = require('express');
  return { createCatalogChangesRouter: () => express.Router() };
});

// Stub Prisma in the shape app.test.ts uses. The analytics path
// never queries it (the injected findUserByUid / resolveAdminAccess
// replace the database lookups), but createApp hands it to every
// other router at build time.
const makeStubPrisma = () => {
  const emptyPage = { count: jest.fn(async () => 0), findMany: jest.fn(async () => []), findUnique: jest.fn(async () => null), findFirst: jest.fn(async () => null) };
  return {
    $queryRaw: jest.fn(async () => []),
    beers: { ...emptyPage, count: jest.fn(async () => 0), findMany: jest.fn(async () => []), findUnique: jest.fn(async () => null) },
    breweries: { ...emptyPage },
    categories: { ...emptyPage },
    styles: { ...emptyPage },
    collections: { ...emptyPage },
    collection_beers: { ...emptyPage },
    beverage_images: { ...emptyPage },
    breweries_geocode: { ...emptyPage },
    users: {
      count: jest.fn(async () => 1),
      findMany: jest.fn(async () => []),
      findUnique: jest.fn(async () => ({ id: 1 })),
    },
    user_beers: { ...emptyPage },
    user_badges: { ...emptyPage },
    friends: { ...emptyPage },
    notifications: { ...emptyPage },
    api_keys: { count: jest.fn(async () => 1), findMany: jest.fn(async () => []) },
  };
};

// Token -> decoded identity. Unknown tokens verify to null, which
// the middleware answers 401.
const verifyIdToken = jest.fn(async (token: string) => {
  const uids: Record<string, string> = {
    'owner-token': 'owner-uid',
    'admin-token': 'admin-uid',
    'plain-token': 'plain-uid',
  };
  const uid = uids[token];
  return uid ? { uid, user_id: uid } : null;
});

// Every test identity has an app profile, as the middleware
// requires after the access check.
const findUserByUid = jest.fn(async (uid: string) => ({ id: 1, uid }));

// Owner UID and granted admin UID resolve to roles; any other
// authenticated user has no admin grant.
const resolveAdminAccess = jest.fn(async (uid: string) => {
  if (uid === 'owner-uid') return 'owner' as const;
  if (uid === 'admin-uid') return 'admin' as const;
  return null;
});

// Fake GA4 Data API client with the same report shapes as
// routes/analytics.test.ts: the totals report (eventName + date)
// returns per-day counts; a breakdown report (eventName +
// customEvent:<param>) returns no rows.
const makeFakeGa4Client = () => ({
  runReport: jest.fn(async (req: Ga4ReportRequest) => {
    if (req.dimensions[1]?.name?.startsWith('customEvent:')) return { rows: [] };
    return {
      rows: [
        { dimensionValues: [{ value: 'login' }, { value: '20261205' }], metricValues: [{ value: '3' }] },
        { dimensionValues: [{ value: 'screen_view' }, { value: '20261205' }], metricValues: [{ value: '10' }] },
      ],
    };
  }),
});

const subject = () => {
  const analyticsDataClient = makeFakeGa4Client();
  const app = createApp({
    prisma: makeStubPrisma(),
    verifyIdToken,
    findUserByUid,
    resolveAdminAccess,
    analyticsDataClient,
  });
  return { app, analyticsDataClient };
};

const get = (app: any, token?: string) => {
  const req = request(app).get('/admin-api/v1/admin/analytics/summary');
  return token ? req.set('Authorization', `Bearer ${token}`) : req;
};

// A rejection body must carry no analytics payload at all.
const expectNoAnalyticsData = (body: any) => {
  expect(body).not.toHaveProperty('totals');
  expect(body).not.toHaveProperty('daily');
  expect(body).not.toHaveProperty('breakdowns');
  expect(body).not.toHaveProperty('period');
};

describe('GET /admin-api/v1/admin/analytics/summary through createApp', () => {
  // GA4_TIMEZONE is read from the environment when createApp builds
  // the analytics router; pin it unset so the timezone assertion is
  // hermetic (the UTC default).
  const savedTimeZone = process.env.GA4_TIMEZONE;
  beforeEach(() => {
    delete process.env.GA4_TIMEZONE;
    jest.clearAllMocks();
  });
  afterAll(() => {
    if (savedTimeZone === undefined) delete process.env.GA4_TIMEZONE;
    else process.env.GA4_TIMEZONE = savedTimeZone;
  });

  it('returns 401 without an Authorization header, with no analytics data and no GA4 calls', async () => {
    const { app, analyticsDataClient } = subject();
    const res = await get(app);
    expect(res.status).toBe(401);
    expectNoAnalyticsData(res.body);
    expect(analyticsDataClient.runReport).not.toHaveBeenCalled();
  });

  it('returns 403 for an authenticated user without an admin grant, with no analytics data and no GA4 calls', async () => {
    const { app, analyticsDataClient } = subject();
    const res = await get(app, 'plain-token');
    expect(res.status).toBe(403);
    expectNoAnalyticsData(res.body);
    expect(analyticsDataClient.runReport).not.toHaveBeenCalled();
  });

  it('returns 200 with aggregate results for an authorized owner', async () => {
    const { app, analyticsDataClient } = subject();
    const res = await get(app, 'owner-token');
    expect(res.status).toBe(200);
    expect(res.body.period).toMatchObject({ days: 30 });
    expect(typeof res.body.period.startDate).toBe('string');
    expect(typeof res.body.period.endDate).toBe('string');
    expect(res.body.totals).toEqual([
      { event: 'screen_view', count: 10 },
      { event: 'login', count: 3 },
    ]);
    expect(Array.isArray(res.body.daily)).toBe(true);
    expect(Array.isArray(res.body.breakdowns)).toBe(true);
    expect(res.body.meta.timezone).toBe('UTC');
    expect(analyticsDataClient.runReport).toHaveBeenCalled();
  });

  it('returns 200 with aggregate results for an authorized admin', async () => {
    const { app, analyticsDataClient } = subject();
    const res = await get(app, 'admin-token');
    expect(res.status).toBe(200);
    expect(res.body.period).toMatchObject({ days: 30 });
    expect(res.body.totals).toEqual([
      { event: 'screen_view', count: 10 },
      { event: 'login', count: 3 },
    ]);
    expect(res.body.meta.timezone).toBe('UTC');
    expect(analyticsDataClient.runReport).toHaveBeenCalled();
  });
});
