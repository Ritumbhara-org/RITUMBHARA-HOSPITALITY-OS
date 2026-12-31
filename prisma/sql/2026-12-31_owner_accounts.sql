-- Owner accounts (lib/analytics/owners.ts). Run once, before the code that uses it. Adds two tables and one empty column.
-- Server-only: RLS on with no policies, so the browser keys cannot read or change them.
CREATE TABLE IF NOT EXISTS "AssetOwner" (
  "id"         TEXT NOT NULL PRIMARY KEY,
  "name"       TEXT NOT NULL,
  "unitIds"    TEXT[] NOT NULL,
  "feeBase"    TEXT NOT NULL CHECK ("feeBase" IN ('PROFIT', 'REVENUE', 'COMPANY')),
  "feePercent" DOUBLE PRECISION NOT NULL CHECK ("feePercent" BETWEEN 0 AND 100),
  "tdsPercent" DOUBLE PRECISION NOT NULL DEFAULT 0 CHECK ("tdsPercent" BETWEEN 0 AND 100),
  "updatedBy"  TEXT,
  "createdAt"  TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"  TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS "OwnerPayment" (
  "id"        TEXT NOT NULL PRIMARY KEY,
  "ownerId"   TEXT NOT NULL REFERENCES "AssetOwner" ("id") ON DELETE RESTRICT,
  "month"     TEXT NOT NULL CHECK ("month" ~ '^\d{4}-(0[1-9]|1[0-2])$'),
  "amount"    DOUBLE PRECISION NOT NULL CHECK ("amount" > 0),
  "paidOn"    TEXT NOT NULL,
  "statement" JSONB NOT NULL,
  "createdBy" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX IF NOT EXISTS "OwnerPayment_ownerId_month_key" ON "OwnerPayment" ("ownerId", "month");
ALTER TABLE "UnitExpense" ADD COLUMN IF NOT EXISTS "fixedCategory" TEXT;
ALTER TABLE "AssetOwner" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "OwnerPayment" ENABLE ROW LEVEL SECURITY;
