-- Week 8: urgent guest messages, their acknowledgement, and messages waiting for a person. Additive only.
-- Safe to run more than once. Apply AFTER 2026-12-17_feedback_updates.sql and BEFORE deploying the code.
-- Server-only: RLS on with no policies.
BEGIN;

CREATE TABLE IF NOT EXISTS "SafetyIncident" (
  "id"             TEXT PRIMARY KEY,
  "code"           TEXT NOT NULL,
  "phone"          TEXT NOT NULL,
  "propertyId"     TEXT REFERENCES "Property"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  "unitId"         TEXT,
  "reservationId"  TEXT,
  "guestId"        TEXT,
  "ticketId"       TEXT REFERENCES "Ticket"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  "createdAt"      TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "lastMessageAt"  TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "lastAlertAt"    TIMESTAMP(3),
  "lastFailedAt"   TIMESTAMP(3),
  "notifiedAt"     TIMESTAMP(3),
  "nextAlertAt"    TIMESTAMP(3),
  "reAlerts"       INTEGER NOT NULL DEFAULT 0,
  "overdueAt"      TIMESTAMP(3),
  "acknowledgedAt" TIMESTAMP(3),
  "acknowledgedBy" TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS "SafetyIncident_code_key" ON "SafetyIncident" ("code");
CREATE INDEX IF NOT EXISTS "SafetyIncident_phone_lastMessageAt_idx" ON "SafetyIncident" ("phone", "lastMessageAt");
CREATE INDEX IF NOT EXISTS "SafetyIncident_acknowledgedAt_nextAlertAt_idx" ON "SafetyIncident" ("acknowledgedAt", "nextAlertAt");
CREATE INDEX IF NOT EXISTS "SafetyIncident_ticketId_idx" ON "SafetyIncident" ("ticketId");
ALTER TABLE "SafetyIncident" ENABLE ROW LEVEL SECURITY;

CREATE TABLE IF NOT EXISTS "GuestMessage" (
  "id"            TEXT PRIMARY KEY,
  "externalId"    TEXT NOT NULL,
  "phone"         TEXT NOT NULL,
  "text"          TEXT NOT NULL DEFAULT '',
  "media"         TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  "mediaTypes"    TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  "reasons"       TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  "status"        TEXT NOT NULL DEFAULT 'NEEDS_REVIEW' CHECK ("status" IN ('NEEDS_REVIEW', 'ATTACHED', 'DISMISSED')),
  "incidentId"    TEXT REFERENCES "SafetyIncident"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  "reservationId" TEXT,
  "propertyId"    TEXT,
  "feedbackId"    TEXT,
  "ticketId"      TEXT,
  "handledBy"     TEXT,
  "handledAt"     TIMESTAMP(3),
  "handledReason" TEXT,
  "createdAt"     TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX IF NOT EXISTS "GuestMessage_externalId_key" ON "GuestMessage" ("externalId");
CREATE INDEX IF NOT EXISTS "GuestMessage_status_createdAt_idx" ON "GuestMessage" ("status", "createdAt");
CREATE INDEX IF NOT EXISTS "GuestMessage_incidentId_idx" ON "GuestMessage" ("incidentId");
ALTER TABLE "GuestMessage" ENABLE ROW LEVEL SECURITY;

-- The trail: what was alerted, what each channel said, who acknowledged, attached or dismissed.
CREATE TABLE IF NOT EXISTS "GuestMessageAudit" (
  "id"         TEXT PRIMARY KEY,
  "incidentId" TEXT REFERENCES "SafetyIncident"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "messageId"  TEXT REFERENCES "GuestMessage"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "action"     TEXT NOT NULL,
  "channel"    TEXT,
  "outcome"    TEXT,
  "actor"      TEXT NOT NULL DEFAULT 'system',
  "detail"     TEXT,
  "createdAt"  TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS "GuestMessageAudit_incidentId_createdAt_idx" ON "GuestMessageAudit" ("incidentId", "createdAt");
CREATE INDEX IF NOT EXISTS "GuestMessageAudit_messageId_createdAt_idx" ON "GuestMessageAudit" ("messageId", "createdAt");
ALTER TABLE "GuestMessageAudit" ENABLE ROW LEVEL SECURITY;

COMMIT;
