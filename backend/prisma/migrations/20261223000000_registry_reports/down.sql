DROP INDEX CONCURRENTLY IF EXISTS "Poisoner_expiresLedger_idx";
DROP INDEX CONCURRENTLY IF EXISTS "Poisoner_reportedAt_idx";
ALTER TABLE "Poisoner" DROP COLUMN IF EXISTS "reportVariant";
ALTER TABLE "Poisoner" DROP COLUMN IF EXISTS "expiresLedger";
ALTER TABLE "Poisoner" DROP COLUMN IF EXISTS "reportTxHash";
ALTER TABLE "Poisoner" DROP COLUMN IF EXISTS "reportedAt";
