-- Audit of price and availability changes sent to Hostex from the OS calendar (lib/hostex/calendar-edit.ts).
-- Run once in the Supabase SQL editor BEFORE turning on HOSTEX_CALENDAR_EDIT. Adds one new table; changes nothing else.
-- Server-only table: RLS on with no policies, so the browser (anon/authenticated keys) cannot read or change it.
CREATE TABLE IF NOT EXISTS "HostexCalendarChange" (
  "id"               TEXT NOT NULL PRIMARY KEY,
  "batchId"          TEXT NOT NULL,
  "actor"            TEXT NOT NULL,
  "unitId"           TEXT NOT NULL,
  "hostexPropertyId" INTEGER NOT NULL,
  "kind"             TEXT NOT NULL,
  "channelType"      TEXT,
  "listingId"        TEXT,
  "dates"            TEXT[] NOT NULL,
  "oldValue"         JSONB NOT NULL,
  "newValue"         TEXT NOT NULL,
  "status"           TEXT NOT NULL DEFAULT 'PENDING',
  "error"            TEXT,
  "createdAt"        TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "checkedAt"        TIMESTAMP(3)
);
CREATE INDEX IF NOT EXISTS "HostexCalendarChange_batchId_idx" ON "HostexCalendarChange" ("batchId");
CREATE INDEX IF NOT EXISTS "HostexCalendarChange_unitId_createdAt_idx" ON "HostexCalendarChange" ("unitId", "createdAt");
CREATE INDEX IF NOT EXISTS "HostexCalendarChange_createdAt_idx" ON "HostexCalendarChange" ("createdAt");
ALTER TABLE "HostexCalendarChange" ENABLE ROW LEVEL SECURITY;
