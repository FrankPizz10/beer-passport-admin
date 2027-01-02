-- Durable earned badges: record WHEN a badge was first earned.
--
-- Additive only. Adds a nullable earned_at column to user_badges and
-- backfills it for rows that are already marked earned, using the row's
-- own created_at (the best evidence inside the same record for when the
-- award was recorded). No rows are created, deleted, or have their earned
-- flag changed by this migration: it does not invent historical awards.
--
-- Hand-written in the repo's migration style: `prisma migrate diff`
-- produced no output in the offline build environment (engine downloads
-- are proxy-blocked), so the SQL was written directly and verified by
-- applying it to a disposable PostgreSQL 16 database.
--
-- Reversible: ALTER TABLE user_badges DROP COLUMN earned_at; restores the
-- prior schema. Nothing else depends on the column.
ALTER TABLE "user_badges" ADD COLUMN "earned_at" TIMESTAMP(0);

UPDATE "user_badges"
SET "earned_at" = "created_at"
WHERE "earned" = true AND "earned_at" IS NULL;
