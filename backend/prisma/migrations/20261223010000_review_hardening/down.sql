DROP INDEX CONCURRENTLY IF EXISTS "Poisoner_suppressedAt_idx";
DROP INDEX CONCURRENTLY IF EXISTS "Poisoner_vettedAt_idx";
DROP TABLE IF EXISTS "ReportExclusion";
ALTER TABLE "Poisoner" DROP COLUMN IF EXISTS "suppressedReason";
ALTER TABLE "Poisoner" DROP COLUMN IF EXISTS "suppressedAt";
ALTER TABLE "Poisoner" DROP COLUMN IF EXISTS "holdReason";
ALTER TABLE "Poisoner" DROP COLUMN IF EXISTS "vettedAt";
ALTER TABLE "Poisoner" DROP COLUMN IF EXISTS "accountCreatedAt";
ALTER TABLE "Poisoner" DROP COLUMN IF EXISTS "reportRegistry";
