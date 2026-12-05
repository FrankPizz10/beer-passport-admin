// Pure Analytics core (P0.11 admin dashboard): the closed mobile event
// taxonomy, date-range validation, GA4 Data API request shapes, and
// response mapping. This module imports nothing from Express or Google
// and never touches credentials, so the Jest suite exercises it
// headlessly with mocked upstream rows.
//
// Privacy rule enforced here, by construction: the server only ever
// requests aggregate counts (eventCount) broken down by event name,
// date, and the four approved event parameters. No per-user dimension
// is ever requested, and the mappers drop any row whose event or
// dimension value is not in the closed allowlists below, so an
// unexpected upstream row can never reach the browser.

// The mobile P0.11 taxonomy (beer-passport docs/analytics.md). The
// admin dashboard reports exactly these events; nothing else.
export const ANALYTICS_EVENTS = [
  'screen_view',
  'login',
  'sign_up',
  'profile_completed',
  'beer_logged',
  'beer_unlogged',
  'collection_created',
  'friend_request_sent',
  'search_performed',
  'share_opened',
  'version_gate_blocked',
  'version_gate_dismissed',
] as const;

export type AnalyticsEventName = (typeof ANALYTICS_EVENTS)[number];

const isAnalyticsEvent = (value: string): value is AnalyticsEventName =>
  (ANALYTICS_EVENTS as readonly string[]).includes(value);

// The mobile screen_view allowlist (beer-passport analytics/events.ts).
// A screen name outside this list is dropped, never displayed.
export const ANALYTICS_SCREEN_NAMES = [
  'Login',
  'CreateNewAccount',
  'CompleteProfile',
  'Category',
  'Beer',
  'Brewery',
  'YourBeers',
  'YourBadges',
  'Collection',
  'Friends',
  'SearchUsers',
  'FriendProfile',
  'Profile',
  'AllCollections',
  'Account',
  'Home',
  'SearchBeers',
  'Notifications',
] as const;

export const ANALYTICS_AUTH_METHODS = ['password', 'google', 'apple'] as const;
export const ANALYTICS_BEER_LOG_SOURCES = ['beer_screen', 'search', 'collection'] as const;
export const ANALYTICS_SHARE_TARGETS = ['beer', 'collection'] as const;

// Per-event breakdown dimension: the single approved event parameter
// for that event, as a GA4 Data API dimension name. Events without an
// entry take no parameters and have no breakdown. The parameter must
// be registered as an event-scoped custom dimension in the GA4
// property (Admin > Custom definitions) before the Data API can
// report on it; see docs/ANALYTICS.md. Until then that breakdown
// report fails and is reported as unavailable, never as empty data.
export const ANALYTICS_EVENT_DIMENSIONS: Record<string, { param: string; dimension: string; values: readonly string[] }> = {
  screen_view: { param: 'screen_name', dimension: 'customEvent:screen_name', values: ANALYTICS_SCREEN_NAMES },
  login: { param: 'method', dimension: 'customEvent:method', values: ANALYTICS_AUTH_METHODS },
  sign_up: { param: 'method', dimension: 'customEvent:method', values: ANALYTICS_AUTH_METHODS },
  beer_logged: { param: 'source', dimension: 'customEvent:source', values: ANALYTICS_BEER_LOG_SOURCES },
  beer_unlogged: { param: 'source', dimension: 'customEvent:source', values: ANALYTICS_BEER_LOG_SOURCES },
  share_opened: { param: 'target', dimension: 'customEvent:target', values: ANALYTICS_SHARE_TARGETS },
};

export const ANALYTICS_RANGE_DAYS = [7, 30, 90] as const;
export const ANALYTICS_DEFAULT_DAYS = 30;
// The server caches one summary per range for this long, bounding
// Data API token use: at most a handful of runReport calls per range
// per TTL window, each costing only a few tokens (see docs/ANALYTICS.md).
export const ANALYTICS_CACHE_TTL_MS = 15 * 60 * 1000;

export type AnalyticsRange = { days: number; startDate: string; endDate: string; timeZone: string };

// The GA4 property reporting timezone, configured with the
// GA4_TIMEZONE env var (see docs/ANALYTICS.md). GA4 interprets the
// submitted startDate/endDate in the property timezone, so the range
// bounds must be computed in that zone too — computing them in UTC
// would end the range on the wrong local day around a UTC midnight
// boundary. When unset the server uses UTC and labels it as such.
export const GA4_DEFAULT_TIMEZONE = 'UTC';

export const isValidAnalyticsTimezone = (timeZone: string): boolean => {
  try {
    // Constructing the formatter throws a RangeError for an unknown
    // IANA name; nothing else about the formatter is used here.
    new Intl.DateTimeFormat('en-US', { timeZone });
    return true;
  } catch {
    return false;
  }
};

// Returns the configured zone, or UTC when unset/empty. Throws for
// an invalid IANA name: callers treat that as "analytics not
// configured" (503), never as a silent fallback to another zone.
export const resolveAnalyticsTimezone = (raw: string | undefined): string => {
  const timeZone = raw === undefined || raw === '' ? GA4_DEFAULT_TIMEZONE : raw;
  if (!isValidAnalyticsTimezone(timeZone)) {
    throw new Error(`Invalid GA4_TIMEZONE: ${raw} is not a valid IANA timezone name`);
  }
  return timeZone;
};

// Calendar date parts of an instant in a zone, via Intl (no date
// library). DST is handled by the platform's tz database: the parts
// are the local wall-clock date at that instant.
export const getDatePartsInTimezone = (now: Date, timeZone: string): { year: number; month: number; day: number } => {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now);
  const get = (type: Intl.DateTimeFormatPartTypes): number =>
    Number(parts.find((p) => p.type === type)?.value);
  return { year: get('year'), month: get('month'), day: get('day') };
};

// Dates are GA4 dates (YYYY-MM-DD) in the property timezone. The
// range ends on "today" in that zone and spans `days` local days
// back from it; the returned timeZone is the zone the bounds were
// computed in, so the response label and the GA4 request dates
// always agree.
export const formatGa4Date = (date: Date): string => date.toISOString().slice(0, 10);

export const parseAnalyticsRange = (
  rawDays: unknown,
  now: Date = new Date(),
  timeZone: string = GA4_DEFAULT_TIMEZONE,
): AnalyticsRange => {
  const resolved = resolveAnalyticsTimezone(timeZone);
  const days = rawDays === undefined || rawDays === null || rawDays === ''
    ? ANALYTICS_DEFAULT_DAYS
    : Number(rawDays);
  if (!Number.isInteger(days) || !(ANALYTICS_RANGE_DAYS as readonly number[]).includes(days)) {
    throw new Error(`days must be one of ${ANALYTICS_RANGE_DAYS.join(', ')}`);
  }
  const { year, month, day } = getDatePartsInTimezone(now, resolved);
  const end = new Date(Date.UTC(year, month - 1, day));
  const start = new Date(end.getTime() - (days - 1) * 24 * 60 * 60 * 1000);
  return { days, startDate: formatGa4Date(start), endDate: formatGa4Date(end), timeZone: resolved };
};

// --- GA4 Data API request/response shapes (minimal subset) ---

// Minimal subset of the Data API RunReportRequest shape. The client
// passes these objects straight to @google-analytics/data, whose
// runReport accepts the same JSON shape.
export type Ga4FilterExpression = {
  filter?: {
    fieldName: string;
    stringFilter?: { value: string };
    inListFilter?: { values: string[] };
  };
};

export type Ga4ReportRequest = {
  dateRanges: { startDate: string; endDate: string }[];
  dimensions: { name: string }[];
  metrics: { name: string }[];
  dimensionFilter?: Ga4FilterExpression;
  limit?: number;
};

export type Ga4Row = {
  dimensionValues?: { value?: string }[];
  metricValues?: { value?: string }[];
};

export type Ga4Report = {
  rows?: Ga4Row[];
  rowCount?: number;
};

// One totals report (event x date) plus one breakdown report per
// dimensioned event. Breakdowns are separate requests so that a
// missing custom-dimension registration fails only that breakdown,
// never the whole summary.
export const buildAnalyticsRequests = (range: AnalyticsRange): { totals: Ga4ReportRequest; breakdowns: { event: AnalyticsEventName; request: Ga4ReportRequest }[] } => {
  const dateRanges = [{ startDate: range.startDate, endDate: range.endDate }];
  const eventFilter = (event: string) => ({
    filter: { fieldName: 'eventName', stringFilter: { value: event } },
  });
  const totals: Ga4ReportRequest = {
    dateRanges,
    dimensions: [{ name: 'eventName' }, { name: 'date' }],
    metrics: [{ name: 'eventCount' }],
    dimensionFilter: {
      filter: {
        fieldName: 'eventName',
        inListFilter: { values: [...ANALYTICS_EVENTS] },
      },
    },
    limit: 10000,
  };
  const breakdowns = (Object.keys(ANALYTICS_EVENT_DIMENSIONS) as AnalyticsEventName[]).map((event) => ({
    event,
    request: {
      dateRanges,
      dimensions: [{ name: 'eventName' }, { name: ANALYTICS_EVENT_DIMENSIONS[event].dimension }],
      metrics: [{ name: 'eventCount' }],
      dimensionFilter: eventFilter(event),
      limit: 1000,
    } as Ga4ReportRequest,
  }));
  return { totals, breakdowns };
};

// --- Mapped (browser-facing) shapes: aggregates only ---

export type AnalyticsEventTotal = { event: AnalyticsEventName; count: number };
export type AnalyticsDailyPoint = { date: string; event: AnalyticsEventName; count: number };
export type AnalyticsBreakdown = { event: AnalyticsEventName; param: string; rows: { value: string; count: number }[] };

const parseCount = (raw: string | undefined): number | null => {
  if (raw === undefined) return null;
  const n = Number(raw);
  return Number.isInteger(n) && n >= 0 ? n : null;
};

// Maps the totals report into per-event totals and per-day points.
// Rows with an unknown event, a malformed date, or a non-integer
// count are dropped; a count of zero is kept (it is real data).
export const mapTotalsReport = (report: Ga4Report): { totals: AnalyticsEventTotal[]; daily: AnalyticsDailyPoint[] } => {
  const totalsByEvent = new Map<AnalyticsEventName, number>();
  const daily: AnalyticsDailyPoint[] = [];
  for (const row of report.rows ?? []) {
    const event = row.dimensionValues?.[0]?.value;
    const date = row.dimensionValues?.[1]?.value;
    const count = parseCount(row.metricValues?.[0]?.value);
    if (!event || !isAnalyticsEvent(event) || !date || !/^\d{8}$/.test(date) || count === null) continue;
    totalsByEvent.set(event, (totalsByEvent.get(event) ?? 0) + count);
    daily.push({ date: `${date.slice(0, 4)}-${date.slice(4, 6)}-${date.slice(6, 8)}`, event, count });
  }
  const totals = (ANALYTICS_EVENTS as readonly AnalyticsEventName[])
    .map((event) => ({ event, count: totalsByEvent.get(event) ?? 0 }))
    .filter((t) => t.count > 0);
  daily.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.event.localeCompare(b.event)));
  return { totals, daily };
};

// Maps one breakdown report. The dimension value must be in the
// closed value set for that event's parameter (unknown values,
// including "(not set)", are dropped). A report that fails upstream
// is the caller's concern; this mapper only ever sees rows.
export const mapBreakdownReport = (event: AnalyticsEventName, report: Ga4Report): AnalyticsBreakdown => {
  const spec = ANALYTICS_EVENT_DIMENSIONS[event];
  const byValue = new Map<string, number>();
  for (const row of report.rows ?? []) {
    const rowEvent = row.dimensionValues?.[0]?.value;
    const value = row.dimensionValues?.[1]?.value;
    const count = parseCount(row.metricValues?.[0]?.value);
    if (rowEvent !== event || !value || !(spec.values as readonly string[]).includes(value) || count === null) continue;
    byValue.set(value, (byValue.get(value) ?? 0) + count);
  }
  return {
    event,
    param: spec.param,
    rows: [...byValue.entries()]
      .map(([value, count]) => ({ value, count }))
      .sort((a, b) => b.count - a.count),
  };
};
