-- Week 8: emergency type, resolution, and one durable row per alert attempt. Additive only.
-- Safe to run more than once. Apply AFTER 2026-12-18_safety_and_review.sql and BEFORE deploying the code.
-- Server-only: RLS on with no policies.
BEGIN;

ALTER TABLE "SafetyIncident" ADD COLUMN IF NOT EXISTS "category"       TEXT NOT NULL DEFAULT 'OTHER';
ALTER TABLE "SafetyIncident" ADD COLUMN IF NOT EXISTS "alertSeq"       INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "SafetyIncident" ADD COLUMN IF NOT EXISTS "resolvedAt"     TIMESTAMP(3);
ALTER TABLE "SafetyIncident" ADD COLUMN IF NOT EXISTS "resolvedBy"     TEXT;
ALTER TABLE "SafetyIncident" ADD COLUMN IF NOT EXISTS "resolutionNote" TEXT;
CREATE INDEX IF NOT EXISTS "SafetyIncident_resolvedAt_createdAt_idx" ON "SafetyIncident" ("resolvedAt", "createdAt");

-- Written before anything is sent, then completed with what the channel said. "seq" 0 means the case could not
-- be saved. The unique key stops the same alert going to the same place twice.
CREATE TABLE IF NOT EXISTS "SafetyAlertAttempt" (
  "id"          TEXT PRIMARY KEY,
  "incidentId"  TEXT REFERENCES "SafetyIncident"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "code"        TEXT NOT NULL,
  "seq"         INTEGER NOT NULL,
  "stage"       TEXT NOT NULL,
  "channel"     TEXT NOT NULL,
  "recipient"   TEXT NOT NULL DEFAULT '',
  "status"      TEXT NOT NULL DEFAULT 'PENDING'
                CHECK ("status" IN ('PENDING', 'ACCEPTED', 'FAILED', 'NOT_CONFIGURED', 'NO_RECIPIENT', 'UNKNOWN')),
  "detail"      TEXT,
  "createdAt"   TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "completedAt" TIMESTAMP(3)
);
CREATE UNIQUE INDEX IF NOT EXISTS "SafetyAlertAttempt_code_seq_channel_recipient_key" ON "SafetyAlertAttempt" ("code", "seq", "channel", "recipient");
CREATE INDEX IF NOT EXISTS "SafetyAlertAttempt_incidentId_createdAt_idx" ON "SafetyAlertAttempt" ("incidentId", "createdAt");
CREATE INDEX IF NOT EXISTS "SafetyAlertAttempt_status_createdAt_idx" ON "SafetyAlertAttempt" ("status", "createdAt");
ALTER TABLE "SafetyAlertAttempt" ENABLE ROW LEVEL SECURITY;

COMMIT;
