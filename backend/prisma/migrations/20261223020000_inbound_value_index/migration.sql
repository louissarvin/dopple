CREATE INDEX CONCURRENTLY IF NOT EXISTS "PaymentEdge_to_native_value_idx" ON "PaymentEdge"("to", "from") WHERE "asset" = 'native' AND "amount" >= 5;
