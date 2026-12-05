// GA4 Data API client (admin dashboard, read-only aggregates).
//
// Access path: the Google Analytics Data API, called server-side with
// the SAME Firebase service-account credential the API already uses
// for Firebase Admin (FIREBASE_CLIENT_EMAIL / FIREBASE_PRIVATE_KEY /
// FIREBASE_PROJECT_ID), or Application Default Credentials when the
// deployment provides GOOGLE_APPLICATION_CREDENTIALS instead. The
// service account needs the Viewer role on the GA4 property (see
// docs/ANALYTICS.md); no new credential is created for Analytics and
// no credential ever leaves the server. The browser only receives the
// aggregates the route returns.
//
// The client is constructed lazily and returns null when Analytics is
// not configured, so the API still boots and every other route is
// unaffected; the analytics route then answers 503
// `analytics_not_configured`.
import { BetaAnalyticsDataClient } from '@google-analytics/data';
import { Ga4Report, Ga4ReportRequest } from './analyticsCore';

// The narrow surface the route needs: one runReport call returning
// rows. Tests inject a fake; production wraps the official client.
export type AnalyticsDataClient = {
  runReport: (request: Ga4ReportRequest) => Promise<Ga4Report>;
};

export type Ga4ClientConfig = {
  propertyId?: string;
  clientEmail?: string;
  privateKey?: string;
  projectId?: string;
  googleApplicationCredentials?: string;
  // IANA name of the GA4 property reporting timezone (GA4_TIMEZONE).
  // Not used by the Data API client itself — GA4 interprets the
  // submitted dates in the property zone — but the route needs the
  // same value to compute the range bounds, so the config is read
  // once here and passed to the router by app.ts.
  timeZone?: string;
};

export const readGa4ClientConfig = (env: NodeJS.ProcessEnv = process.env): Ga4ClientConfig => ({
  propertyId: env.GA4_PROPERTY_ID,
  clientEmail: env.FIREBASE_CLIENT_EMAIL,
  privateKey: env.FIREBASE_PRIVATE_KEY,
  projectId: env.FIREBASE_PROJECT_ID,
  googleApplicationCredentials: env.GOOGLE_APPLICATION_CREDENTIALS,
  timeZone: env.GA4_TIMEZONE,
});

// A client can be built when the property id is known AND a Google
// credential is available: either the Firebase service-account
// variables or Application Default Credentials.
export const isGa4Configured = (config: Ga4ClientConfig = readGa4ClientConfig()): boolean => {
  if (!config.propertyId) return false;
  if (config.clientEmail && config.privateKey) return true;
  if (config.googleApplicationCredentials) return true;
  return false;
};

const toGa4Rows = (response: any): Ga4Report => {
  const rows = Array.isArray(response?.rows)
    ? response.rows.map((row: any) => ({
        dimensionValues: (row.dimensionValues ?? []).map((d: any) => ({ value: d?.value })),
        metricValues: (row.metricValues ?? []).map((m: any) => ({ value: m?.value })),
      }))
    : [];
  return { rows, rowCount: typeof response?.rowCount === 'number' ? response.rowCount : rows.length };
};

export const createGa4AnalyticsClient = (
  config: Ga4ClientConfig = readGa4ClientConfig(),
): AnalyticsDataClient | null => {
  if (!isGa4Configured(config)) return null;
  const property = `properties/${config.propertyId}`;
  const client =
    config.clientEmail && config.privateKey
      ? new BetaAnalyticsDataClient({
          projectId: config.projectId,
          credentials: {
            client_email: config.clientEmail,
            private_key: config.privateKey.replace(/\\n/g, '\n'),
          },
        })
      : new BetaAnalyticsDataClient({ projectId: config.projectId });
  return {
    runReport: async (request: Ga4ReportRequest) => {
      const [response] = await client.runReport({ property, ...request });
      return toGa4Rows(response);
    },
  };
};
