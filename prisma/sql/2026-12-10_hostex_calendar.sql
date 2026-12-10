-- Hostex availability + nightly rates, copied read-only into the OS (lib/hostex/calendar.ts, /api/cron/hostex-calendar).
-- Server-only table: RLS on with no policies, so the browser (anon/authenticated keys) cannot read or change it.
CREATE TABLE IF NOT EXISTS "HostexCalendarDay" (
  "hostexPropertyId" INTEGER NOT NULL,
  "date"             DATE NOT NULL,
  "unitId"           TEXT,
  "available"        BOOLEAN,
  "blockRemarks"     TEXT,
  "price"            DECIMAL(12,2),
  "currency"         TEXT,
  "minStay"          INTEGER,
  "priceChannel"     TEXT,
  "listingId"        TEXT,
  "fetchedAt"        TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY ("hostexPropertyId", "date")
);
CREATE INDEX IF NOT EXISTS "HostexCalendarDay_unitId_date_idx" ON "HostexCalendarDay" ("unitId", "date");
CREATE INDEX IF NOT EXISTS "HostexCalendarDay_date_idx" ON "HostexCalendarDay" ("date");
ALTER TABLE "HostexCalendarDay" ENABLE ROW LEVEL SECURITY;
