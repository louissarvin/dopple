-- Persisted replay of the registry's events for /v1/stats registry.onChain. Additive: two new tables.
CREATE TABLE "RegistryReplay" (
    "contractId" TEXT NOT NULL,
    "cursor" TEXT NOT NULL,
    "lastEventId" TEXT NOT NULL,
    "ledger" INTEGER NOT NULL,
    "sawDeploy" BOOLEAN NOT NULL,
    "deployLedger" INTEGER,
    "paused" BOOLEAN NOT NULL DEFAULT false,
    "gapFrom" INTEGER,
    "gapTo" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RegistryReplay_pkey" PRIMARY KEY ("contractId")
);

CREATE TABLE "RegistryListing" (
    "contractId" TEXT NOT NULL,
    "address" TEXT NOT NULL,
    "expires" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RegistryListing_pkey" PRIMARY KEY ("contractId","address")
);

CREATE INDEX "RegistryListing_contractId_expires_idx" ON "RegistryListing"("contractId", "expires");

ALTER TABLE "RegistryListing" ADD CONSTRAINT "RegistryListing_contractId_fkey" FOREIGN KEY ("contractId") REFERENCES "RegistryReplay"("contractId") ON DELETE RESTRICT ON UPDATE CASCADE;
