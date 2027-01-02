-- Follow requests for private accounts (finding F-4).
--
-- Adds the follow_requests table: a row is a pending request from
-- requester_id to target_id, and nothing more. Approval deletes the row
-- and creates the pair in friends; decline deletes the row. There is no
-- status column by design, so a request can never be read as consent to
-- view the target's activity.
--
-- Also adds the FOLLOW_REQUEST value to the NotificationType enum so a
-- target can be notified of a pending request with the existing
-- notifications mechanism (same pattern as NEW_FRIEND). PostgreSQL 12+
-- allows ADD VALUE inside a transaction as long as the new value is not
-- used by the same transaction; this migration does not use it.
--
-- No data changes: users.private already defaults to false, so every
-- existing user stays public, and every existing friends pair already
-- counts as an approved follow. Nothing here needs a backfill.
--
-- Hand-written in the repo's migration style and verified against the
-- schema; reversible by dropping the table and leaving the enum value
-- in place (PostgreSQL cannot remove enum values, and an unused value
-- is harmless).

-- AlterEnum
ALTER TYPE "NotificationType" ADD VALUE 'FOLLOW_REQUEST';

-- CreateTable
CREATE TABLE "follow_requests" (
    "id" SERIAL NOT NULL,
    "requester_id" INTEGER NOT NULL,
    "target_id" INTEGER NOT NULL,
    "created_at" TIMESTAMP(0) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(0) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "follow_requests_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "fk_follow_requests_target_id_idx" ON "follow_requests"("target_id");

-- CreateIndex
CREATE UNIQUE INDEX "unique_follow_request_pair" ON "follow_requests"("requester_id", "target_id");

-- AddForeignKey
ALTER TABLE "follow_requests" ADD CONSTRAINT "fk_follow_requests_requester_id" FOREIGN KEY ("requester_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE "follow_requests" ADD CONSTRAINT "fk_follow_requests_target_id" FOREIGN KEY ("target_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE NO ACTION;
