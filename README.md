# Access at https://admin.beer-passport.com

BeerPassport admin site (React client) and admin API (Express +
Prisma, under `server/`). See `docs/DEPLOYMENT_RUNBOOK.md` for
runtime configuration and deployment, and `docs/ANALYTICS.md` for
the read-only product-analytics dashboard (Product → Analytics in
the admin nav; aggregate mobile Firebase Analytics events via the
GA4 Data API, `GET /admin-api/v1/admin/analytics/summary`).
