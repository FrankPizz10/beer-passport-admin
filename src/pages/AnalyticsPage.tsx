import React, { useState } from "react";
import { ApiError } from "../api/client";
import { ANALYTICS_RANGE_DAYS, AnalyticsSummary, fetchAnalyticsSummary } from "../api/analytics";
import { useApiData } from "../api/useApiData";
import { DataTable } from "../components/DataTable";
import { EmptyState, ErrorState, Loading } from "../components/States";

// Read-only product analytics for the mobile app (mobile P0.11
// taxonomy). All numbers are aggregates from the GA4 Data API via
// the admin API; the page never sees or requests identifiers, free
// text, or per-user rows. See docs/ANALYTICS.md.

// The server answers 503 with error.code `analytics_not_configured`
// when the API has no GA4 property id or credential. apiGet carries
// the parsed body on ApiError.details, so the page can tell the
// setup state apart from a generic upstream failure.
const isNotConfigured = (error: Error | null): boolean => {
  if (!error || !(error instanceof ApiError)) return false;
  const details = (error as ApiError).details;
  return details?.error?.code === "analytics_not_configured";
};

const AnalyticsPage: React.FC = () => {
  const [days, setDays] = useState<number>(30);
  const { data, loading, error, reload } = useApiData(() => fetchAnalyticsSummary(days), [days]);

  if (loading) return <Loading />;
  if (error) {
    if (isNotConfigured(error)) {
      return (
        <div>
          <h1>Analytics</h1>
          <div className="state-box" role="status">
            <p>
              <strong>Analytics is not configured on this API server.</strong>
            </p>
            <p>
              The admin API needs a GA4 property id (<code>GA4_PROPERTY_ID</code>) and the API
              service account granted Viewer access on that GA4 property before it can report mobile
              events. No data is collected or changed by this page.
            </p>
            <p>
              Setup steps: <code>docs/ANALYTICS.md</code> in the admin repo (section
              &ldquo;Setup&rdquo;).
            </p>
            <button type="button" onClick={reload}>
              Retry
            </button>
          </div>
        </div>
      );
    }
    if (error instanceof ApiError && error.status === 403) {
      return (
        <div>
          <h1>Analytics</h1>
          <ErrorState message="You do not have access to Analytics. Ask the owner for admin access." />
        </div>
      );
    }
    return (
      <div>
        <h1>Analytics</h1>
        <ErrorState message={error.message} onRetry={reload} />
      </div>
    );
  }

  const summary: AnalyticsSummary | null = data;
  const totals = summary ? [...summary.totals].sort((a, b) => b.count - a.count) : [];
  const hasData = totals.length > 0;
  const maxTotal = totals.length > 0 ? totals[0].count : 0;

  return (
    <div>
      <h1>Analytics</h1>
      <p>
        Aggregate mobile app events (Firebase Analytics) for the selected period. Counts only — no
        users, emails, names, search text, or other identifying data is shown here.
      </p>
      <div className="analytics-range" role="group" aria-label="Reporting period">
        {ANALYTICS_RANGE_DAYS.map((d) => (
          <button
            key={d}
            type="button"
            className={d === days ? "btn btn-primary" : "btn"}
            aria-pressed={d === days}
            onClick={() => setDays(d)}
          >
            {d} days
          </button>
        ))}
      </div>
      {summary && (
        <p className="analytics-meta">
          Period: {summary.period.startDate} to {summary.period.endDate} ({summary.period.days}{" "}
          days). Dates are in the {summary.meta.timezone} timezone. {summary.meta.dataFreshness}
        </p>
      )}
      {!hasData && (
        <EmptyState message="No analytics events in this period. Events appear here once the mobile app reports them and GA4 has processed them." />
      )}
      {hasData && (
        <>
          <h2>Events</h2>
          <div className="counts-grid">
            {totals.map(({ event, count }) => (
              <div className="count-card" key={event}>
                <div className="count-name">{event}</div>
                <div className="count-value">{count.toLocaleString()}</div>
                <div
                  className="analytics-bar-track"
                  role="img"
                  aria-label={`${event}: ${count} of ${maxTotal} events`}
                >
                  <div
                    className="analytics-bar-fill"
                    style={{ width: `${maxTotal > 0 ? Math.round((count / maxTotal) * 100) : 0}%` }}
                  />
                </div>
              </div>
            ))}
          </div>
          <h2>Daily trend</h2>
          <DataTable
            columns={[
              { key: "date", label: "Date" },
              { key: "event", label: "Event" },
              { key: "count", label: "Events" },
            ]}
            rows={summary?.daily ?? []}
            emptyMessage="No daily events in this period."
            rowKey={(row) => `${row.date}-${row.event}`}
          />
          {summary?.breakdowns.map((breakdown) => (
            <div key={breakdown.event}>
              <h2>
                {breakdown.event} by {breakdown.param}
              </h2>
              <DataTable
                columns={[
                  { key: "value", label: breakdown.param },
                  { key: "count", label: "Events" },
                ]}
                rows={breakdown.rows}
                emptyMessage={`No ${breakdown.param} values in this period.`}
                rowKey={(row) => row.value}
              />
            </div>
          ))}
          {summary && summary.meta.breakdownsUnavailable.length > 0 && (
            <div>
              <h2>Breakdowns unavailable</h2>
              {summary.meta.breakdownsUnavailable.map((item) => (
                <p key={item.event}>
                  <strong>{item.event}:</strong> {item.reason}
                </p>
              ))}
            </div>
          )}
        </>
      )}
    </div>
  );
};

export default AnalyticsPage;
