// Not-found regression coverage for the analytics endpoint through
// the COMPLETE production createApp wiring.
//
// Why this file exists: on 2026-12-06 the live admin site rendered
// the Analytics page but showed "Resource not found." — the exact
// body of the API's final unmatched-route handler in app.ts. The
// deployed frontend was current (it contained this page and its
// API call), but the running API build predated the PR #55 merge
// that added the analytics route, so GET
// /admin-api/v1/admin/analytics/summary fell through to the 404
// handler for authorized admins. The source was never missing the
// feature; it was a frontend/API version mismatch. This suite pins
// the production wiring so a future refactor that drops or moves
// the analytics mount fails loudly instead of silently 404ing.
//
// How it differs from server/src/app.analytics.test.ts: that suite
// mocks three unrelated router modules (discoveryManifests,
// collectionAdmin, catalogChanges) so it can run in the dev VM,
// whose generated Prisma client is a stub. This suite mocks
// NOTHING: it imports the real createApp and every module it loads,
// with only createApp's own test dependencies injected (stub
// Prisma, fake token verifier, fake findUserByUid, fake
// resolveAdminAccess, fake GA4 client). It therefore cannot
// compile in this VM: the stub Prisma client's broken typing makes
// ts-jest fail in unrelated modules on the createApp import path
// (first hit: src/observability.ts, whose client.$on handlers lose
// their types; Prisma.Sql / Prisma.InputJsonValue errors in
// discoveryManifestCore / collectionAdmin / catalogChanges are the
// same root cause). The untouched src/app.test.ts fails here with
// the identical errors. CI, which runs `prisma generate`, is this
// suite's verifier; there it must pass.
//
// Cases: no Authorization header → 401 with no GA4 calls; an
// authenticated user without an admin grant → 403 with no GA4
// calls; an authorized owner and an authorized admin each → 200
// with aggregate results — and in the 200 cases, an explicit
// assertion that the response is NOT the unmatched-route 404 (the
// regression): status is not 404 and the body does not contain
// "Resource not found".
import request from 'supertest';
import { createApp } from './app';
import { Ga4ReportRequest } from './analyticsCore';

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

// The regression assertion: a served summary must not be the API's
// unmatched-route response ("Resource not found.").
const expectNotUnmatchedRoute = (res: request.Response) => {
  expect(res.status).not.toBe(404);
  expect(JSON.stringify(res.body)).not.toContain('Resource not found');
  expect(res.text).not.toContain('Resource not found');
};

describe('GET /admin-api/v1/admin/analytics/summary through createApp (full wiring, no mocks)', () => {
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

  it('returns 200 with aggregate results for an authorized owner — never the unmatched-route 404', async () => {
    const { app, analyticsDataClient } = subject();
    const res = await get(app, 'owner-token');
    expect(res.status).toBe(200);
    expectNotUnmatchedRoute(res);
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

  it('returns 200 with aggregate results for an authorized admin — never the unmatched-route 404', async () => {
    const { app, analyticsDataClient } = subject();
    const res = await get(app, 'admin-token');
    expect(res.status).toBe(200);
    expectNotUnmatchedRoute(res);
    expect(res.body.period).toMatchObject({ days: 30 });
    expect(res.body.totals).toEqual([
      { event: 'screen_view', count: 10 },
      { event: 'login', count: 3 },
    ]);
    expect(res.body.meta.timezone).toBe('UTC');
    expect(analyticsDataClient.runReport).toHaveBeenCalled();
  });
});
