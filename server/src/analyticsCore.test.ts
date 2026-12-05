import {
  ANALYTICS_EVENT_DIMENSIONS,
  buildAnalyticsRequests,
  mapBreakdownReport,
  mapTotalsReport,
  parseAnalyticsRange,
} from './analyticsCore';

describe('parseAnalyticsRange', () => {
  const now = new Date('2026-12-05T12:00:00Z');
  it('defaults to 30 days ending today', () => {
    expect(parseAnalyticsRange(undefined, now)).toEqual({ days: 30, startDate: '2026-11-06', endDate: '2026-12-05' });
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
