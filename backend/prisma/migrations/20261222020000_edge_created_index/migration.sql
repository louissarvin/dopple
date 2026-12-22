-- Lets the loss sweep read only edges inserted since its last run.
-- CONCURRENTLY keeps the indexer writing while the index builds on a large table.
CREATE INDEX CONCURRENTLY IF NOT EXISTS "PaymentEdge_createdAt_idx" ON "PaymentEdge"("createdAt");
