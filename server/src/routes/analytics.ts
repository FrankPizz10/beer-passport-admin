// Read-only Analytics summary: GET /admin-api/v1/admin/analytics/summary
//
// Authorization is the shared admin API boundary (decodeAdminToken in
// app.ts): any admitted admin role (owner or admin) may read it. The
// route adds no ownerOnly gate — this dashboard shows aggregate
// product behavior, strictly less sensitive than the Users pages
// admins already read. Tightening it to owner-only is a one-line
// change (add the ownerOnly guard from routes/admin.ts) plus hiding
// the nav item for non-owners; see docs/ANALYTICS.md.
//
// Data comes from the GA4 Data API through the injected client; the
// browser only ever receives the aggregates mapped here. When the
// server has no GA4 property id or credential, the route answers 503
// with the stable code `analytics_not_configured` and the client
// renders the setup state. Breakdown reports that fail upstream
// (almost always an unregistered custom dimension — see
// docs/ANALYTICS.md) are reported as unavailable, never as empty
// data, and never fail the whole summary.
import { Router, Request, Response } from 'express';
import { ApiError, invalidParameter, sendError, serviceUnavailable } from '../errors';
import {
  ANALYTICS_CACHE_TTL_MS,
  ANALYTICS_EVENT_DIMENSIONS,
  AnalyticsBreakdown,
  AnalyticsDailyPoint,
  AnalyticsEventTotal,
  buildAnalyticsRequests,
  mapBreakdownReport,
  mapTotalsReport,
  parseAnalyticsRange,
} from '../analyticsCore';
import { AnalyticsDataClient } from '../analyticsClient';

export type AnalyticsSummary = {
  period: { days: number; startDate: string; endDate: string };
  totals: AnalyticsEventTotal[];
  daily: AnalyticsDailyPoint[];
  breakdowns: AnalyticsBreakdown[];
  meta: {
    timezone: string;
    dataFreshness: string;
    breakdownsUnavailable: { event: string; reason: string }[];
  };
};

export type AnalyticsRouterDeps = {
  getClient: () => AnalyticsDataClient | null;
  now?: () => Date;
  cacheTtlMs?: number;
};

const NOT_CONFIGURED_MESSAGE =
  'Analytics is not configured on this API server. Set GA4_PROPERTY_ID and grant the API service account Viewer access on the GA4 property (see docs/ANALYTICS.md).';

export const createAnalyticsRouter = (deps: AnalyticsRouterDeps) => {
  const router = Router();
  const getNow = deps.now ?? (() => new Date());
  const cacheTtlMs = deps.cacheTtlMs ?? ANALYTICS_CACHE_TTL_MS;
  const cache = new Map<number, { fetchedAt: number; summary: AnalyticsSummary }>();

  router.get(
    '/admin/analytics/summary',
    (req: Request, res: Response) => {
      (async () => {
        let range;
        try {
          range = parseAnalyticsRange(req.query.days, getNow());
        } catch (e) {
          throw invalidParameter((e as Error).message);
        }
        const client = deps.getClient();
        if (!client) {
          throw new ApiError(503, 'service_unavailable', NOT_CONFIGURED_MESSAGE, {
            code: 'analytics_not_configured',
          });
        }
        const cached = cache.get(range.days);
        if (cached && getNow().getTime() - cached.fetchedAt < cacheTtlMs) {
          return res.json(cached.summary);
        }
        const { totals, breakdowns } = buildAnalyticsRequests(range);
        let totalsReport;
        try {
          totalsReport = await client.runReport(totals);
        } catch (e) {
          console.error('Analytics totals report failed', e);
          throw serviceUnavailable('Analytics data is temporarily unavailable.');
        }
        const mapped = mapTotalsReport(totalsReport);
        const breakdownResults: AnalyticsBreakdown[] = [];
        const breakdownsUnavailable: { event: string; reason: string }[] = [];
        for (const { event, request } of breakdowns) {
          try {
            const report = await client.runReport(request);
            breakdownResults.push(mapBreakdownReport(event, report));
          } catch (e) {
            // An unregistered custom dimension (or any other upstream
            // failure) degrades this breakdown only. The reason shown
            // to the admin is generic; the upstream detail stays in
            // the server log and never reaches the browser.
            console.error(`Analytics breakdown report failed for ${event}`, e);
            breakdownsUnavailable.push({
              event,
              reason:
                'Breakdown unavailable. The event parameter is usually not registered as an event-scoped custom dimension in GA4 yet — see docs/ANALYTICS.md.',
            });
          }
        }
        const summary: AnalyticsSummary = {
          period: range,
          totals: mapped.totals,
          daily: mapped.daily,
          breakdowns: breakdownResults,
          meta: {
            timezone: 'GA4 property timezone',
            dataFreshness:
              'GA4 standard processing can lag 24–48 hours; the most recent day is usually partial.',
            breakdownsUnavailable,
          },
        };
        cache.set(range.days, { fetchedAt: getNow().getTime(), summary });
        return res.json(summary);
      })().catch((e) => sendError(res, e));
    },
  );

  return router;
};

export { ANALYTICS_EVENT_DIMENSIONS };
