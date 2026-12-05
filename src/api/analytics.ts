import { apiGet } from "./client";

// Browser-facing shape of GET /admin-api/v1/admin/analytics/summary
// (server/src/routes/analytics.ts). Aggregates only: counts by event,
// date, and approved dimension — never per-user rows, identifiers,
// or free text.
export type AnalyticsEventTotal = { event: string; count: number };
export type AnalyticsDailyPoint = { date: string; event: string; count: number };
export type AnalyticsBreakdown = {
  event: string;
  param: string;
  rows: { value: string; count: number }[];
};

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

export const ANALYTICS_RANGE_DAYS = [7, 30, 90] as const;

export const fetchAnalyticsSummary = (days: number): Promise<AnalyticsSummary> =>
  apiGet<AnalyticsSummary>("/admin/analytics/summary", { days });
