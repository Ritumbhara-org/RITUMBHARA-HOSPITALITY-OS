-- Running costs per unit for Analytics > Profit (lib/analytics/expenses.ts). Run once. Adds one new table; changes nothing else.
-- Server-only: RLS on with no policies, so the browser keys cannot read or change it.
CREATE TABLE IF NOT EXISTS "UnitExpense" (
  "id"        TEXT NOT NULL PRIMARY KEY,
  "month"     TEXT NOT NULL CHECK ("month" ~ '^\d{4}-(0[1-9]|1[0-2])$'),
  "category"  TEXT NOT NULL,
  "amount"    DOUBLE PRECISION NOT NULL CHECK ("amount" > 0),
  "unitIds"   TEXT[] NOT NULL,
  "note"      TEXT,
  "source"    TEXT NOT NULL DEFAULT 'manual',
  "createdBy" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS "UnitExpense_month_idx" ON "UnitExpense" ("month");
ALTER TABLE "UnitExpense" ENABLE ROW LEVEL SECURITY;
