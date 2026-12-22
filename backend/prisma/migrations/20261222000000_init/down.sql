-- DropForeignKey
ALTER TABLE "public"."Poisoner" DROP CONSTRAINT "Poisoner_campaignId_fkey";

-- DropForeignKey
ALTER TABLE "public"."PoisonEvent" DROP CONSTRAINT "PoisonEvent_poisoner_fkey";

-- DropForeignKey
ALTER TABLE "public"."Loss" DROP CONSTRAINT "Loss_poisoner_fkey";

-- DropTable
DROP TABLE "public"."PaymentEdge";

-- DropTable
DROP TABLE "public"."AccountOrigin";

-- DropTable
DROP TABLE "public"."AccountMerge";

-- DropTable
DROP TABLE "public"."Poisoner";

-- DropTable
DROP TABLE "public"."PoisonEvent";

-- DropTable
DROP TABLE "public"."Campaign";

-- DropTable
DROP TABLE "public"."Loss";

-- DropTable
DROP TABLE "public"."DirectoryEntry";

-- DropTable
DROP TABLE "public"."IndexerCursor";

-- DropTable
DROP TABLE "public"."ErrorLog";
