-- Two automatic replies: early check-in, and the property manager's number (lib/brain/fixed-replies.ts). Run once, before the code that uses it.
-- 1. A setting that sends only these two. 2. One manager number per property; the numbers themselves are typed in on the Unit Brains page or
-- added by hand, never written in this file. Changes no existing row. Server-only: RLS on with no policies.
ALTER TABLE "AutoReplySetting" DROP CONSTRAINT IF EXISTS "AutoReplySetting_mode_check";
ALTER TABLE "AutoReplySetting" ADD CONSTRAINT "AutoReplySetting_mode_check" CHECK ("mode" IN ('OFF', 'WATCH', 'FIXED', 'ON'));
CREATE TABLE IF NOT EXISTS "PropertyManagerPhone" (
  "propertyId" TEXT NOT NULL PRIMARY KEY,
  "phone"      TEXT NOT NULL,
  "updatedBy"  TEXT,
  "updatedAt"  TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
ALTER TABLE "PropertyManagerPhone" ENABLE ROW LEVEL SECURITY;
