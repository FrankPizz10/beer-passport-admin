import React from "react";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import AnalyticsPage from "./AnalyticsPage";
import { apiGet, ApiError } from "../api/client";

jest.mock("../api/client", () => ({
  apiGet: jest.fn(),
  ApiError: class ApiError extends Error {
    status: number;
    details?: any;
    constructor(status: number, message: string, details?: any) {
      super(message);
      this.status = status;
      this.details = details;
    }
  },
}));

const mockApiGet = apiGet as jest.Mock;

const summary = {
  period: { days: 30, startDate: "2026-11-06", endDate: "2026-12-05" },
  totals: [
    { event: "screen_view", count: 10 },
    { event: "login", count: 3 },
  ],
  daily: [
    { date: "2026-12-05", event: "login", count: 3 },
    { date: "2026-12-05", event: "screen_view", count: 10 },
  ],
  breakdowns: [
    {
      event: "login",
      param: "method",
      rows: [{ value: "password", count: 3 }],
    },
  ],
  meta: {
    timezone: "America/New_York",
    dataFreshness:
      "GA4 standard processing can lag 24–48 hours; the most recent day is usually partial.",
    breakdownsUnavailable: [],
  },
};

beforeEach(() => {
  jest.clearAllMocks();
});

it("shows loading, then totals, daily trend, and breakdowns with the period labeled", async () => {
  mockApiGet.mockResolvedValueOnce(summary);
  render(<AnalyticsPage />);
  expect(screen.getByText("Loading...")).toBeInTheDocument();
  await screen.findByRole("heading", { name: "Events" });
  expect(mockApiGet).toHaveBeenCalledWith("/admin/analytics/summary", { days: 30 });
  // screen_view appears in both the totals card and the daily table.
  expect(screen.getAllByText("screen_view")).toHaveLength(2);
  expect(screen.getAllByText("10")).toHaveLength(2);
  expect(screen.getByText(/Period: 2026-11-06 to 2026-12-05/)).toBeInTheDocument();
  expect(screen.getByText(/Dates are in the America\/New_York timezone/)).toBeInTheDocument();
  expect(screen.getByText(/24–48 hours/)).toBeInTheDocument();
  expect(screen.getByText("login by method")).toBeInTheDocument();
  expect(screen.getByText("password")).toBeInTheDocument();
});

it("refetches with the selected range when a range button is pressed", async () => {
  mockApiGet.mockResolvedValue(summary);
  render(<AnalyticsPage />);
  await screen.findByRole("heading", { name: "Events" });
  await userEvent.click(screen.getByRole("button", { name: "7 days" }));
  await waitFor(() =>
    expect(mockApiGet).toHaveBeenCalledWith("/admin/analytics/summary", { days: 7 }),
  );
});

it("shows the empty state when there are no events in the period", async () => {
  mockApiGet.mockResolvedValueOnce({ ...summary, totals: [], daily: [], breakdowns: [] });
  render(<AnalyticsPage />);
  await screen.findByText(/No analytics events in this period/);
});

it("shows an error instead of the empty state when an older API does not support analytics", async () => {
  mockApiGet.mockRejectedValueOnce(new ApiError(404, "Resource not found."));
  render(<AnalyticsPage />);
  expect(await screen.findByRole("alert")).toHaveTextContent("Resource not found.");
  expect(screen.queryByText(/No analytics events in this period/)).not.toBeInTheDocument();
});

it("shows the setup state when the API reports analytics_not_configured", async () => {
  mockApiGet.mockRejectedValueOnce(
    new ApiError(503, "Analytics is not configured.", {
      error: { code: "analytics_not_configured", message: "Analytics is not configured." },
    }),
  );
  render(<AnalyticsPage />);
  await screen.findByText(/Analytics is not configured on this API server/);
  expect(screen.getByText(/GA4_PROPERTY_ID/)).toBeInTheDocument();
  expect(screen.queryByText(/No analytics events/)).not.toBeInTheDocument();
});

it("shows the permission state on 403", async () => {
  mockApiGet.mockRejectedValueOnce(new ApiError(403, "Unauthorized Admin"));
  render(<AnalyticsPage />);
  await screen.findByText(/You do not have access to Analytics/);
  expect(screen.queryByRole("button", { name: "Retry" })).not.toBeInTheDocument();
});

it("shows the generic error state with retry otherwise, and retry refetches", async () => {
  mockApiGet
    .mockRejectedValueOnce(new ApiError(503, "Analytics data is temporarily unavailable."))
    .mockResolvedValueOnce(summary);
  render(<AnalyticsPage />);
  await screen.findByText("Analytics data is temporarily unavailable.");
  await userEvent.click(screen.getByRole("button", { name: "Retry" }));
  await screen.findByRole("heading", { name: "Events" });
  expect(mockApiGet).toHaveBeenCalledTimes(2);
});

it("lists unavailable breakdowns instead of silently omitting them", async () => {
  mockApiGet.mockResolvedValueOnce({
    ...summary,
    breakdowns: [],
    meta: {
      ...summary.meta,
      breakdownsUnavailable: [
        {
          event: "screen_view",
          reason: "Breakdown unavailable. The event parameter is usually not registered yet.",
        },
      ],
    },
  });
  render(<AnalyticsPage />);
  await screen.findByText("Breakdowns unavailable");
  expect(screen.getByText(/screen_view:/)).toBeInTheDocument();
});
