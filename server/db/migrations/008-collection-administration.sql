-- Admin database mirror of the canonical collection-retirement/history migration.
-- Production must apply the matching migration from beer-passport-server once;
-- do not apply both copies to the same database.
BEGIN;

ALTER TABLE collections ADD COLUMN retired_at timestamptz(6);

CREATE TABLE collection_history_events (
  id serial PRIMARY KEY,
  collection_id integer NOT NULL,
  action varchar(32) NOT NULL,
  actor_uid varchar(255) NOT NULL,
  before_data jsonb NOT NULL,
  after_data jsonb NOT NULL,
  created_at timestamptz(6) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX collection_history_events_collection_id_id_idx
  ON collection_history_events(collection_id, id);

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'beerpassport_admin_viewer') THEN
    GRANT SELECT ON collection_history_events TO beerpassport_admin_viewer;
  END IF;
END $$;

COMMIT;
