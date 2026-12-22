-- Testnet registry listing per poisoner, written by the attestor worker. Nullable, so no backfill needed.
ALTER TABLE "Poisoner" ADD COLUMN "reportedAt" TIMESTAMP(3);
ALTER TABLE "Poisoner" ADD COLUMN "reportTxHash" TEXT;
ALTER TABLE "Poisoner" ADD COLUMN "expiresLedger" INTEGER;
ALTER TABLE "Poisoner" ADD COLUMN "reportVariant" INTEGER;

CREATE INDEX CONCURRENTLY IF NOT EXISTS "Poisoner_reportedAt_idx" ON "Poisoner"("reportedAt");
CREATE INDEX CONCURRENTLY IF NOT EXISTS "Poisoner_expiresLedger_idx" ON "Poisoner"("expiresLedger");
