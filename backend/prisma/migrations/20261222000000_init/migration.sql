-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";

-- CreateTable
CREATE TABLE "PaymentEdge" (
    "id" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "from" TEXT NOT NULL,
    "fromMuxed" TEXT,
    "to" TEXT NOT NULL,
    "toMuxed" TEXT,
    "fromSuf" CHAR(4) NOT NULL,
    "toSuf" CHAR(4) NOT NULL,
    "amount" DECIMAL(40,7) NOT NULL,
    "asset" TEXT NOT NULL,
    "memoType" TEXT,
    "memo" TEXT,
    "ledger" INTEGER NOT NULL,
    "ts" TIMESTAMP(3) NOT NULL,
    "txHash" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PaymentEdge_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AccountOrigin" (
    "id" TEXT NOT NULL,
    "account" TEXT NOT NULL,
    "funder" TEXT NOT NULL,
    "startingBalance" DECIMAL(40,7) NOT NULL,
    "ledger" INTEGER NOT NULL,
    "ts" TIMESTAMP(3) NOT NULL,
    "txHash" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AccountOrigin_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AccountMerge" (
    "id" TEXT NOT NULL,
    "account" TEXT NOT NULL,
    "into" TEXT NOT NULL,
    "amount" DECIMAL(40,7),
    "ledger" INTEGER NOT NULL,
    "ts" TIMESTAMP(3) NOT NULL,
    "txHash" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AccountMerge_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Poisoner" (
    "address" TEXT NOT NULL,
    "funder" TEXT,
    "funderSource" TEXT,
    "mergedInto" TEXT,
    "firstSeen" TIMESTAMP(3) NOT NULL,
    "lastSeen" TIMESTAMP(3) NOT NULL,
    "hits" INTEGER NOT NULL DEFAULT 0,
    "campaignId" TEXT,
    "attributedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Poisoner_pkey" PRIMARY KEY ("address")
);

-- CreateTable
CREATE TABLE "PoisonEvent" (
    "id" TEXT NOT NULL,
    "poisoner" TEXT NOT NULL,
    "poisonerMuxed" TEXT,
    "target" TEXT NOT NULL,
    "imitates" TEXT NOT NULL,
    "variant" TEXT NOT NULL,
    "tier" TEXT NOT NULL,
    "pre" INTEGER NOT NULL,
    "suf" INTEGER NOT NULL,
    "direction" TEXT NOT NULL,
    "amount" DECIMAL(40,7) NOT NULL,
    "asset" TEXT NOT NULL,
    "memoType" TEXT,
    "memo" TEXT,
    "delaySec" INTEGER NOT NULL,
    "txHash" TEXT NOT NULL,
    "realTxHash" TEXT NOT NULL,
    "realEdgeId" TEXT NOT NULL,
    "ledger" INTEGER NOT NULL,
    "ts" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PoisonEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Campaign" (
    "id" TEXT NOT NULL,
    "poisoners" INTEGER NOT NULL DEFAULT 0,
    "events" INTEGER NOT NULL DEFAULT 0,
    "targets" INTEGER NOT NULL DEFAULT 0,
    "losses" INTEGER NOT NULL DEFAULT 0,
    "lossXlm" DECIMAL(40,7) NOT NULL DEFAULT 0,
    "parent" TEXT,
    "enrichedAt" TIMESTAMP(3),
    "firstSeen" TIMESTAMP(3) NOT NULL,
    "lastSeen" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Campaign_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Loss" (
    "id" TEXT NOT NULL,
    "poisoner" TEXT NOT NULL,
    "victim" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "amount" DECIMAL(40,7) NOT NULL,
    "asset" TEXT NOT NULL,
    "dusted" BOOLEAN NOT NULL,
    "txHash" TEXT NOT NULL,
    "ledger" INTEGER NOT NULL,
    "ts" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Loss_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DirectoryEntry" (
    "address" TEXT NOT NULL,
    "found" BOOLEAN NOT NULL,
    "name" TEXT,
    "domain" TEXT,
    "tags" TEXT[],
    "fetchedAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DirectoryEntry_pkey" PRIMARY KEY ("address")
);

-- CreateTable
CREATE TABLE "IndexerCursor" (
    "id" TEXT NOT NULL,
    "ledger" INTEGER NOT NULL,
    "cursor" TEXT,
    "floor" INTEGER,
    "done" BOOLEAN NOT NULL DEFAULT false,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "IndexerCursor_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ErrorLog" (
    "id" TEXT NOT NULL,
    "errorCode" TEXT NOT NULL,
    "message" TEXT NOT NULL,
    "statusCode" INTEGER NOT NULL,
    "context" TEXT,
    "method" TEXT,
    "path" TEXT,
    "userAgent" TEXT,
    "ip" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ErrorLog_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "PaymentEdge_from_toSuf_ts_idx" ON "PaymentEdge"("from", "toSuf", "ts");

-- CreateIndex
CREATE INDEX "PaymentEdge_to_fromSuf_ts_idx" ON "PaymentEdge"("to", "fromSuf", "ts");

-- CreateIndex
CREATE INDEX "PaymentEdge_to_ts_idx" ON "PaymentEdge"("to", "ts");

-- CreateIndex
CREATE INDEX "PaymentEdge_txHash_idx" ON "PaymentEdge"("txHash");

-- CreateIndex
CREATE INDEX "PaymentEdge_ts_idx" ON "PaymentEdge"("ts");

-- CreateIndex
CREATE INDEX "AccountOrigin_account_ts_idx" ON "AccountOrigin"("account", "ts");

-- CreateIndex
CREATE INDEX "AccountOrigin_funder_ts_idx" ON "AccountOrigin"("funder", "ts");

-- CreateIndex
CREATE INDEX "AccountOrigin_ts_idx" ON "AccountOrigin"("ts");

-- CreateIndex
CREATE INDEX "AccountMerge_account_ts_idx" ON "AccountMerge"("account", "ts");

-- CreateIndex
CREATE INDEX "AccountMerge_into_ts_idx" ON "AccountMerge"("into", "ts");

-- CreateIndex
CREATE INDEX "AccountMerge_ts_idx" ON "AccountMerge"("ts");

-- CreateIndex
CREATE INDEX "Poisoner_funder_idx" ON "Poisoner"("funder");

-- CreateIndex
CREATE INDEX "Poisoner_campaignId_lastSeen_idx" ON "Poisoner"("campaignId", "lastSeen");

-- CreateIndex
CREATE INDEX "Poisoner_lastSeen_idx" ON "Poisoner"("lastSeen");

-- CreateIndex
CREATE INDEX "Poisoner_attributedAt_idx" ON "Poisoner"("attributedAt");

-- CreateIndex
CREATE INDEX "PoisonEvent_ts_idx" ON "PoisonEvent"("ts");

-- CreateIndex
CREATE INDEX "PoisonEvent_variant_ts_idx" ON "PoisonEvent"("variant", "ts");

-- CreateIndex
CREATE INDEX "PoisonEvent_tier_ts_idx" ON "PoisonEvent"("tier", "ts");

-- CreateIndex
CREATE INDEX "PoisonEvent_target_ts_idx" ON "PoisonEvent"("target", "ts");

-- CreateIndex
CREATE INDEX "PoisonEvent_poisoner_ts_idx" ON "PoisonEvent"("poisoner", "ts");

-- CreateIndex
CREATE INDEX "PoisonEvent_txHash_idx" ON "PoisonEvent"("txHash");

-- CreateIndex
CREATE INDEX "PoisonEvent_realTxHash_idx" ON "PoisonEvent"("realTxHash");

-- CreateIndex
CREATE INDEX "Campaign_lastSeen_idx" ON "Campaign"("lastSeen");

-- CreateIndex
CREATE INDEX "Loss_ts_idx" ON "Loss"("ts");

-- CreateIndex
CREATE INDEX "Loss_poisoner_idx" ON "Loss"("poisoner");

-- CreateIndex
CREATE INDEX "Loss_victim_idx" ON "Loss"("victim");

-- CreateIndex
CREATE INDEX "Loss_txHash_idx" ON "Loss"("txHash");

-- CreateIndex
CREATE INDEX "ErrorLog_errorCode_idx" ON "ErrorLog"("errorCode");

-- CreateIndex
CREATE INDEX "ErrorLog_createdAt_idx" ON "ErrorLog"("createdAt");

-- AddForeignKey
ALTER TABLE "Poisoner" ADD CONSTRAINT "Poisoner_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "Campaign"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PoisonEvent" ADD CONSTRAINT "PoisonEvent_poisoner_fkey" FOREIGN KEY ("poisoner") REFERENCES "Poisoner"("address") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Loss" ADD CONSTRAINT "Loss_poisoner_fkey" FOREIGN KEY ("poisoner") REFERENCES "Poisoner"("address") ON DELETE RESTRICT ON UPDATE CASCADE;
