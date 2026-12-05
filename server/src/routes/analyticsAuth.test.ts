// Authorization integration coverage for the analytics endpoint.
//
// What this file proves: GET /admin-api/v1/admin/analytics/summary
// through the REAL createDecodeAdminToken middleware factory and the
// REAL createAnalyticsRouter, mounted together on an Express app in
// exactly the shape app.ts uses — the middleware on the `/admin-api/v1`
// router, the analytics router mounted inside it, with injected fake
// verifyIdToken / findUserByUid / resolveAccess deps and a fake GA4
// client. Unauthenticated → 401, authenticated without an admin grant
// → 403, owner and admin → 200 with aggregates, and the 401/403
// responses carry no analytics data.
//
// What it does NOT cover: the full createApp wiring (the literal
// createApp import cannot compile in this VM — the pre-existing
// Prisma stub; see analytics.test.ts). In particular this test does
// not exercise the production Firebase verifier, the Prisma-backed
// findUserByUid / resolveAdminAccess, or the real GA4 client; CI,
// which runs `prisma generate`, is the verifier for the createApp
// mount itself. The middleware factory, the route, the mount prefix,
// and the dep-injection shape are the same as production.
import express from 'express';
import request from 'supertest';
import { createDecodeAdminToken } from '../middleware/decodeAdminToken';
import { createAnalyticsRouter } from './analytics';
import { Ga4ReportRequest } from '../analyticsCore';

// Token -> decoded identity. 'expired-token' simulates a Firebase
// auth-coded verification failure.
const verifyIdToken = jest.fn(async (token: string) => {
  if (token === 'expired-token') {
    const err: any = new Error('expired');
    err.code = 'auth/id-token-expired';
    throw err;
  }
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
const resolveAccess = jest.fn(async (uid: string) => {
  if (uid === 'owner-uid') return 'owner' as const;
  if (uid === 'admin-uid') return 'admin' as const;
  return null;
});

const fakeClient = {
  runReport: jest.fn(async (req: Ga4ReportRequest) => {
    if (req.dimensions[1]?.name?.startsWith('customEvent:')) return { rows: [] };
    return {
      rows: [
        { dimensionValues: [{ value: 'login' }, { value: '20261205' }], metricValues: [{ value: '3' }] },
      ],
    };
  }),
};

const subject = () => {
  const app = express();
  const api = express.Router();
  api.use(createDecodeAdminToken({ verifyIdToken, findUserByUid, resolveAccess }));
  api.use(createAnalyticsRouter({ getClient: () => fakeClient, now: () => new Date('2026-12-05T12:00:00Z') }));
  app.use('/admin-api/v1', api);
  return app;
};

const get = (app: any, auth?: string) => {
  const req = request(app).get('/admin-api/v1/admin/analytics/summary?days=7');
  return auth ? req.set('Authorization', auth) : req;
};

it('returns 401 with no analytics data when unauthenticated', async () => {
  const res = await get(subject());
  expect(res.status).toBe(401);
  expect(res.body).toEqual({ message: 'Unauthorized' });
  expect(res.body.totals).toBeUndefined();
  expect(res.body.period).toBeUndefined();
  expect(fakeClient.runReport).not.toHaveBeenCalled();
});

it('returns 401 with no analytics data for an expired token', async () => {
  const res = await get(subject(), 'Bearer expired-token');
  expect(res.status).toBe(401);
  expect(res.body.totals).toBeUndefined();
  expect(fakeClient.runReport).not.toHaveBeenCalled();
});

it('returns 403 with no analytics data for an authenticated user without an admin grant', async () => {
  const res = await get(subject(), 'Bearer plain-token');
  expect(res.status).toBe(403);
  expect(res.body).toEqual({ message: 'Unauthorized Admin' });
  expect(res.body.totals).toBeUndefined();
  expect(res.body.period).toBeUndefined();
  expect(fakeClient.runReport).not.toHaveBeenCalled();
});

it('returns aggregates for an authenticated owner', async () => {
  const res = await get(subject(), 'Bearer owner-token');
  expect(res.status).toBe(200);
  expect(res.body.totals).toEqual([{ event: 'login', count: 3 }]);
  expect(res.body.period).toMatchObject({ days: 7, endDate: '2026-12-05' });
});

it('returns aggregates for an authenticated admin', async () => {
  const res = await get(subject(), 'Bearer admin-token');
  expect(res.status).toBe(200);
  expect(res.body.totals).toEqual([{ event: 'login', count: 3 }]);
});
