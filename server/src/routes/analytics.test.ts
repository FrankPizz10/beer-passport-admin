// Route tests mount the analytics router on a bare Express app,
// NOT through createApp: this VM cannot download the Prisma query
// engine (proxy-blocked), so the generated client is a stub and any
// test importing app.ts fails at load in Prisma.Sql / Prisma.sql
// (pre-existing: src/routes/adminAccess.test.ts fails identically
// here). The router itself never touches Prisma, so this harness
// exercises its real HTTP behavior; CI (which runs `prisma
// generate`) runs the same file unchanged.
//
// Authorization is NOT tested here on purpose: the route adds no
// gate of its own. Enforcement is the shared decodeAdminToken
// middleware plus mounting inside the authenticated `/admin-api/v1`
// router in app.ts. The middleware's own 401 / 403 behavior is
// covered by server/src/middleware/decodeAdminToken.test.ts, and
// the mounted endpoint (real middleware factory + real router) is
// covered by server/src/routes/analyticsAuth.test.ts. What this file
// proves is the route's own contract: range validation, the
// not-configured 503, upstream failure handling, breakdown
// degradation, caching, timezone handling, and privacy-safe mapping.
import express from 'express';
import request from 'supertest';
import { createAnalyticsRouter } from './analytics';
import { Ga4ReportRequest } from '../analyticsCore';
import { installRequestLogging } from '../observability';

afterEach(() => jest.restoreAllMocks());

// Fake GA4 Data API client. The totals report (dimensions eventName +
// date) returns per-day counts; a breakdown report (dimensions
// eventName + customEvent:<param>) returns the parameter split. The
// rows deliberately include poisoned values an upstream bug could
// return: an unlisted event and unlisted dimension values.
const totalsRows = [
  { dimensionValues: [{ value: 'login' }, { value: '20261205' }], metricValues: [{ value: '3' }] },
  { dimensionValues: [{ value: 'screen_view' }, { value: '20261205' }], metricValues: [{ value: '10' }] },
  { dimensionValues: [{ value: 'user_email' }, { value: '20261205' }], metricValues: [{ value: '9' }] },
];
const breakdownRows: Record<string, any[]> = {
  screen_view: [
    { dimensionValues: [{ value: 'screen_view' }, { value: 'Home' }], metricValues: [{ value: '8' }] },
    { dimensionValues: [{ value: 'screen_view' }, { value: 'EvilScreen' }], metricValues: [{ value: '7' }] },
  ],
  login: [
    { dimensionValues: [{ value: 'login' }, { value: 'password' }], metricValues: [{ value: '2' }] },
    { dimensionValues: [{ value: 'login' }, { value: 'sso' }], metricValues: [{ value: '6' }] },
  ],
};

const makeClient = (opts: { failTotals?: boolean; failBreakdowns?: boolean } = {}) => {
  const runReport = jest.fn(async (req: Ga4ReportRequest) => {
    if (opts.failTotals && req.dimensions.map((d) => d.name).join() === 'eventName,date') {
      throw new Error('upstream down');
    }
    if (opts.failBreakdowns && req.dimensions[1]?.name?.startsWith('customEvent:')) {
      throw new Error('dimension not registered');
    }
    if (req.dimensions[1]?.name?.startsWith('customEvent:')) {
      const event = req.dimensionFilter?.filter?.stringFilter?.value ?? '';
      return { rows: breakdownRows[event] ?? [] };
    }
    return { rows: totalsRows };
  });
  return { runReport };
};

const subject = (client: any, opts: { now?: Date; timeZone?: string } = {}) => {
  const app = express();
  installRequestLogging(app);
  app.use(createAnalyticsRouter({
    getClient: () => client,
    now: () => opts.now ?? new Date('2026-12-05T12:00:00Z'),
    timeZone: opts.timeZone,
  }));
  return app;
};

it('returns aggregates with poisoned upstream values dropped', async () => {
  const client = makeClient();
  const res = await request(subject(client)).get('/admin/analytics/summary?days=30');
  expect(res.status).toBe(200);
  expect(res.body.period).toMatchObject({ days: 30, startDate: '2026-11-06', endDate: '2026-12-05' });
  // The poisoned event row is dropped: only the two real events appear.
  expect(res.body.totals).toEqual([
    { event: 'screen_view', count: 10 },
    { event: 'login', count: 3 },
  ]);
  // Poisoned dimension values are dropped from breakdowns.
  const screens = res.body.breakdowns.find((b: any) => b.event === 'screen_view');
  expect(screens.rows).toEqual([{ value: 'Home', count: 8 }]);
  const methods = res.body.breakdowns.find((b: any) => b.event === 'login');
  expect(methods.rows).toEqual([{ value: 'password', count: 2 }]);
  expect(res.body.meta.timezone).toBe('UTC');
  expect(res.body.meta.breakdownsUnavailable).toEqual([]);
});

it('uses the configured property timezone for the period, label, and GA4 request dates', async () => {
  const client = makeClient();
  // 02:00 UTC is still Dec 4 in New York, so the 7-day period ends
  // Dec 4 and the label names the configured zone.
  const res = await request(
    subject(client, { now: new Date('2026-12-05T02:00:00Z'), timeZone: 'America/New_York' }),
  ).get('/admin/analytics/summary?days=7');
  expect(res.status).toBe(200);
  expect(res.body.period).toMatchObject({ days: 7, startDate: '2026-11-28', endDate: '2026-12-04' });
  expect(res.body.meta.timezone).toBe('America/New_York');
  // The dates submitted to GA4 are exactly the displayed dates.
  const totalsCall = client.runReport.mock.calls.find(
    (c: any[]) => c[0].dimensions.map((d: any) => d.name).join() === 'eventName,date',
  );
  expect(totalsCall).toBeDefined();
  expect(totalsCall![0].dateRanges).toEqual([{ startDate: '2026-11-28', endDate: '2026-12-04' }]);
});

it('answers 503 analytics_not_configured for an invalid GA4_TIMEZONE without calling GA4', async () => {
  const client = makeClient();
  const res = await request(subject(client, { timeZone: 'Not/AZone' })).get('/admin/analytics/summary');
  expect(res.status).toBe(503);
  expect(res.body.error.code).toBe('analytics_not_configured');
  expect(client.runReport).not.toHaveBeenCalled();
});

it('rejects invalid date ranges with 400', async () => {
  const client = makeClient();
  for (const days of ['15', '0', 'abc']) {
    const res = await request(subject(client)).get(`/admin/analytics/summary?days=${days}`);
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('invalid_parameter');
  }
  expect(client.runReport).not.toHaveBeenCalled();
});

it('answers 503 analytics_not_configured when the GA4 client is absent', async () => {
  const res = await request(subject(null)).get('/admin/analytics/summary');
  expect(res.status).toBe(503);
  expect(res.body.error.code).toBe('analytics_not_configured');
});

it('answers 503 when the totals report fails upstream', async () => {
  const client = makeClient({ failTotals: true });
  const errors: string[] = [];
  jest.spyOn(console, 'error').mockImplementation((...args: any[]) => { errors.push(String(args[0])); });
  const res = await request(subject(client)).get('/admin/analytics/summary');
  expect(res.status).toBe(503);
  expect(res.body.error.code).toBe('service_unavailable');
  const record = JSON.parse(errors.find((line) => line.includes('"event":"application_error"'))!);
  expect(record.requestId).not.toBe('unknown');
  expect(record.error.message).toBe('upstream down');
});

it('degrades a failed breakdown to unavailable instead of failing the summary', async () => {
  const client = makeClient({ failBreakdowns: true });
  const res = await request(subject(client)).get('/admin/analytics/summary');
  expect(res.status).toBe(200);
  expect(res.body.totals).toEqual([
    { event: 'screen_view', count: 10 },
    { event: 'login', count: 3 },
  ]);
  expect(res.body.breakdowns).toEqual([]);
  expect(res.body.meta.breakdownsUnavailable).toHaveLength(6);
  expect(res.body.meta.breakdownsUnavailable[0].event).toBe('screen_view');
});

it('caches a repeated identical range instead of calling GA4 again', async () => {
  const client = makeClient();
  const app = subject(client);
  await request(app).get('/admin/analytics/summary?days=7');
  await request(app).get('/admin/analytics/summary?days=7');
  expect(client.runReport).toHaveBeenCalledTimes(7); // 1 totals + 6 breakdowns, once
  await request(app).get('/admin/analytics/summary?days=30');
  expect(client.runReport).toHaveBeenCalledTimes(14);
});
