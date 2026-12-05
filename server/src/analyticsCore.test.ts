import {
  ANALYTICS_EVENT_DIMENSIONS,
  buildAnalyticsRequests,
  mapBreakdownReport,
  mapTotalsReport,
  parseAnalyticsRange,
  resolveAnalyticsTimezone,
} from './analyticsCore';

describe('parseAnalyticsRange', () => {
  const now = new Date('2026-12-05T12:00:00Z');
  it('defaults to 30 days ending today', () => {
    expect(parseAnalyticsRange(undefined, now)).toEqual({ days: 30, startDate: '2026-11-06', endDate: '2026-12-05', timeZone: 'UTC' });
  });
  it('accepts 7 and 90', () => {
    expect(parseAnalyticsRange('7', now).startDate).toBe('2026-11-29');
    expect(parseAnalyticsRange(90, now).startDate).toBe('2026-09-07');
  });
  it('rejects anything outside 7/30/90', () => {
    for (const bad of ['15', '0', '-7', 'abc', 31, 1.5]) {
      expect(() => parseAnalyticsRange(bad as never, now)).toThrow('days must be one of 7, 30, 90');
    }
  });
});

describe('parseAnalyticsRange in a property timezone', () => {
  // 02:00 UTC is still the previous evening in New York (EST, UTC-5),
  // so the range must end on Dec 4, not on the UTC date Dec 5.
  it('ends the range on the previous local day before the UTC boundary (America/New_York)', () => {
    expect(parseAnalyticsRange(7, new Date('2026-12-05T02:00:00Z'), 'America/New_York')).toEqual({
      days: 7, startDate: '2026-11-28', endDate: '2026-12-04', timeZone: 'America/New_York',
    });
  });
  // 06:00 UTC is 01:00 the same morning in New York, so the range
  // ends on Dec 5.
  it('ends the range on the same local day after the UTC boundary (America/New_York)', () => {
    expect(parseAnalyticsRange(7, new Date('2026-12-05T06:00:00Z'), 'America/New_York')).toEqual({
      days: 7, startDate: '2026-11-29', endDate: '2026-12-05', timeZone: 'America/New_York',
    });
  });
  // Sydney is AEDT (UTC+11) in December: 14:00 UTC on Dec 4 is
  // 01:00 on Dec 5 locally, so the range ends on Dec 5.
  it('ends the range on the next local day in a positive-offset zone (Australia/Sydney)', () => {
    expect(parseAnalyticsRange(7, new Date('2026-12-04T14:00:00Z'), 'Australia/Sydney')).toEqual({
      days: 7, startDate: '2026-11-29', endDate: '2026-12-05', timeZone: 'Australia/Sydney',
    });
  });
  // 13:30 UTC on Dec 5 is 00:30 on Dec 6 in Sydney.
  it('crosses into the next local day late in the UTC day (Australia/Sydney)', () => {
    expect(parseAnalyticsRange(30, new Date('2026-12-05T13:30:00Z'), 'Australia/Sydney')).toEqual({
      days: 30, startDate: '2026-11-07', endDate: '2026-12-06', timeZone: 'Australia/Sydney',
    });
  });
  it('defaults to UTC when no timezone is given', () => {
    // 02:00 UTC is Dec 5 in UTC, so the range ends Dec 5.
    expect(parseAnalyticsRange(7, new Date('2026-12-05T02:00:00Z'))).toEqual({
      days: 7, startDate: '2026-11-29', endDate: '2026-12-05', timeZone: 'UTC',
    });
  });
});

describe('resolveAnalyticsTimezone', () => {
  it('returns UTC for undefined and empty input', () => {
    expect(resolveAnalyticsTimezone(undefined)).toBe('UTC');
    expect(resolveAnalyticsTimezone('')).toBe('UTC');
  });
  it('passes a valid IANA name through unchanged', () => {
    expect(resolveAnalyticsTimezone('America/New_York')).toBe('America/New_York');
  });
  it('throws for an invalid timezone name', () => {
    expect(() => resolveAnalyticsTimezone('Not/AZone')).toThrow('Invalid GA4_TIMEZONE');
    expect(() => parseAnalyticsRange(7, new Date('2026-12-05T12:00:00Z'), 'Not/AZone')).toThrow('Invalid GA4_TIMEZONE');
  });
});

describe('buildAnalyticsRequests', () => {
  it('requests only aggregates for the closed taxonomy', () => {
    const range = parseAnalyticsRange(7, new Date('2026-12-05T12:00:00Z'));
    const { totals, breakdowns } = buildAnalyticsRequests(range);
    expect(totals.dimensions.map((d) => d.name)).toEqual(['eventName', 'date']);
    expect(totals.metrics).toEqual([{ name: 'eventCount' }]);
    expect(totals.dimensionFilter?.filter?.inListFilter?.values).toHaveLength(12);
    expect(breakdowns.map((b) => b.event).sort()).toEqual([
      'beer_logged', 'beer_unlogged', 'login', 'screen_view', 'share_opened', 'sign_up',
    ]);
    const screen = breakdowns.find((b) => b.event === 'screen_view');
    expect(screen?.request.dimensions.map((d) => d.name)).toEqual(['eventName', 'customEvent:screen_name']);
    expect(breakdowns.every((b) => b.request.metrics[0].name === 'eventCount')).toBe(true);
  });
});

describe('mapTotalsReport', () => {
  it('sums per-event totals and keeps per-day points', () => {
    const { totals, daily } = mapTotalsReport({
      rows: [
        { dimensionValues: [{ value: 'login' }, { value: '20261204' }], metricValues: [{ value: '3' }] },
        { dimensionValues: [{ value: 'login' }, { value: '20261205' }], metricValues: [{ value: '2' }] },
        { dimensionValues: [{ value: 'screen_view' }, { value: '20261205' }], metricValues: [{ value: '10' }] },
      ],
    });
    expect(totals).toEqual([
      { event: 'screen_view', count: 10 },
      { event: 'login', count: 5 },
    ]);
    expect(daily).toEqual([
      { date: '2026-12-04', event: 'login', count: 3 },
      { date: '2026-12-05', event: 'login', count: 2 },
      { date: '2026-12-05', event: 'screen_view', count: 10 },
    ]);
  });
  it('drops rows for unknown events, malformed dates, and non-integer counts', () => {
    const { totals, daily } = mapTotalsReport({
      rows: [
        { dimensionValues: [{ value: 'user_email' }, { value: '20261205' }], metricValues: [{ value: '9' }] },
        { dimensionValues: [{ value: 'login' }, { value: 'not-a-date' }], metricValues: [{ value: '4' }] },
        { dimensionValues: [{ value: 'login' }, { value: '20261205' }], metricValues: [{ value: '-1' }] },
        { dimensionValues: [{ value: 'login' }, { value: '20261205' }], metricValues: [{ value: '1.5' }] },
        { dimensionValues: [{ value: 'login' }, { value: '20261205' }], metricValues: [{ value: '1' }] },
      ],
    });
    expect(totals).toEqual([{ event: 'login', count: 1 }]);
    expect(daily).toHaveLength(1);
  });
});

describe('mapBreakdownReport', () => {
  it('keeps only allowlisted dimension values, sorted by count', () => {
    const breakdown = mapBreakdownReport('screen_view', {
      rows: [
        { dimensionValues: [{ value: 'screen_view' }, { value: 'Home' }], metricValues: [{ value: '8' }] },
        { dimensionValues: [{ value: 'screen_view' }, { value: 'Beer' }], metricValues: [{ value: '12' }] },
        // "(not set)" and an unlisted screen are dropped, never shown.
        { dimensionValues: [{ value: 'screen_view' }, { value: '(not set)' }], metricValues: [{ value: '99' }] },
        { dimensionValues: [{ value: 'screen_view' }, { value: 'EvilScreen' }], metricValues: [{ value: '7' }] },
        // A row for another event in this report is dropped.
        { dimensionValues: [{ value: 'login' }, { value: 'Home' }], metricValues: [{ value: '5' }] },
      ],
    });
    expect(breakdown).toEqual({
      event: 'screen_view',
      param: 'screen_name',
      rows: [
        { value: 'Beer', count: 12 },
        { value: 'Home', count: 8 },
      ],
    });
  });
  it('exposes the dimension spec per event', () => {
    expect(ANALYTICS_EVENT_DIMENSIONS.login).toMatchObject({ param: 'method', dimension: 'customEvent:method' });
    expect(ANALYTICS_EVENT_DIMENSIONS.profile_completed).toBeUndefined();
  });
});
