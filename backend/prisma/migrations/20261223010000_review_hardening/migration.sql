ALTER TABLE "Poisoner" ADD COLUMN "reportRegistry" TEXT;
ALTER TABLE "Poisoner" ADD COLUMN "accountCreatedAt" TIMESTAMP(3);
ALTER TABLE "Poisoner" ADD COLUMN "vettedAt" TIMESTAMP(3);
ALTER TABLE "Poisoner" ADD COLUMN "holdReason" TEXT;
ALTER TABLE "Poisoner" ADD COLUMN "suppressedAt" TIMESTAMP(3);
ALTER TABLE "Poisoner" ADD COLUMN "suppressedReason" TEXT;

UPDATE "Poisoner" SET "reportRegistry" = 'CDKGOJW6UUQIHEGPXE3HKZD6PSOXFX3IY3HBCZKMIHNCDLXHYCQGRWXE'
WHERE "reportTxHash" IS NOT NULL;

CREATE TABLE "ReportExclusion" (
    "address" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ReportExclusion_pkey" PRIMARY KEY ("address")
);

CREATE INDEX CONCURRENTLY IF NOT EXISTS "Poisoner_vettedAt_idx" ON "Poisoner"("vettedAt");
CREATE INDEX CONCURRENTLY IF NOT EXISTS "Poisoner_suppressedAt_idx" ON "Poisoner"("suppressedAt");
