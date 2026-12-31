-- Costs that repeat every month (lib/analytics/fixed.ts). Run once, before the code that uses it. Adds one new table; changes nothing else.
-- Server-only: RLS on with no policies, so the browser keys cannot read or change it.
CREATE TABLE IF NOT EXISTS "FixedCost" (
  "id"        TEXT NOT NULL PRIMARY KEY,
  "category"  TEXT NOT NULL,
  "amount"    DOUBLE PRECISION NOT NULL CHECK ("amount" > 0),
  "unitIds"   TEXT[] NOT NULL CHECK (cardinality("unitIds") > 0),
  "from"      TEXT NOT NULL CHECK ("from" ~ '^\d{4}-(0[1-9]|1[0-2])$'),
  "until"     TEXT CHECK ("until" ~ '^\d{4}-(0[1-9]|1[0-2])$'),
  "note"      TEXT,
  "createdBy" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
ALTER TABLE "FixedCost" ENABLE ROW LEVEL SECURITY;
