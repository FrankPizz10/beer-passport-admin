-- Safe collection administration with durable membership and retirement history.
ALTER TABLE "collections" ADD COLUMN "retired_at" TIMESTAMPTZ(6);

CREATE TABLE "collection_history_events" (
    "id" SERIAL NOT NULL,
    "collection_id" INTEGER NOT NULL,
    "action" VARCHAR(32) NOT NULL,
    "actor_uid" VARCHAR(255) NOT NULL,
    "before_data" JSONB NOT NULL,
    "after_data" JSONB NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "collection_history_events_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "collection_history_events_collection_id_id_idx"
    ON "collection_history_events"("collection_id", "id");
