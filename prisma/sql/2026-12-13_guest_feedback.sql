-- Week 8: post-checkout feedback and complaints (lib/feedback).
-- Additive only: new enums and tables, no change to existing columns or data. Safe to run more than once.
-- Apply BEFORE deploying the code. Server-only tables: RLS on with no policies.
BEGIN;

DO $$ BEGIN
  CREATE TYPE "FeedbackRequestStatus" AS ENUM ('SCHEDULED', 'AWAITING', 'SUBMITTED', 'OPTED_OUT', 'SUPPRESSED', 'EXHAUSTED', 'CANCELLED', 'FAILED');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  CREATE TYPE "FeedbackSendStatus" AS ENUM ('CLAIMED', 'SENT', 'FAILED');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  CREATE TYPE "FeedbackSource" AS ENUM ('WHATSAPP', 'PORTAL');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  CREATE TYPE "FeedbackSentiment" AS ENUM ('POSITIVE', 'NEUTRAL', 'NEGATIVE');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  CREATE TYPE "FeedbackClassification" AS ENUM ('PENDING', 'DONE', 'FAILED');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE TABLE IF NOT EXISTS "GuestMessagingPreference" (
  "phone"            TEXT PRIMARY KEY,
  "feedbackOptOut"   BOOLEAN NOT NULL DEFAULT false,
  "optedOutAt"       TIMESTAMP(3),
  "optOutSource"     TEXT,
  "optOutMessageSid" TEXT,
  "optedInAt"        TIMESTAMP(3),
  "createdAt"        TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"        TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS "FeedbackRequest" (
  "id"               TEXT PRIMARY KEY,
  "reservationId"    TEXT NOT NULL,
  "guestId"          TEXT NOT NULL,
  "propertyId"       TEXT NOT NULL,
  "phone"            TEXT NOT NULL,
  "status"           "FeedbackRequestStatus" NOT NULL DEFAULT 'SCHEDULED',
  "statusReason"     TEXT,
  "remindersSent"    INTEGER NOT NULL DEFAULT 0,
  "nextSendAt"       TIMESTAMP(3),
  "lastSentAt"       TIMESTAMP(3),
  "shareRequestedAt" TIMESTAMP(3),
  "submittedAt"      TIMESTAMP(3),
  "createdAt"        TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"        TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX IF NOT EXISTS "FeedbackRequest_reservationId_key" ON "FeedbackRequest" ("reservationId");
CREATE INDEX IF NOT EXISTS "FeedbackRequest_status_nextSendAt_idx" ON "FeedbackRequest" ("status", "nextSendAt");
CREATE INDEX IF NOT EXISTS "FeedbackRequest_phone_status_idx" ON "FeedbackRequest" ("phone", "status");

CREATE TABLE IF NOT EXISTS "FeedbackSend" (
  "id"          TEXT PRIMARY KEY,
  "requestId"   TEXT NOT NULL,
  "sequence"    INTEGER NOT NULL,
  "status"      "FeedbackSendStatus" NOT NULL DEFAULT 'CLAIMED',
  "attempts"    INTEGER NOT NULL DEFAULT 1,
  "providerSid" TEXT,
  "error"       TEXT,
  "createdAt"   TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"   TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX IF NOT EXISTS "FeedbackSend_requestId_sequence_key" ON "FeedbackSend" ("requestId", "sequence");
CREATE UNIQUE INDEX IF NOT EXISTS "FeedbackSend_providerSid_key" ON "FeedbackSend" ("providerSid");

CREATE TABLE IF NOT EXISTS "Feedback" (
  "id"                TEXT PRIMARY KEY,
  "source"            "FeedbackSource" NOT NULL,
  "externalId"        TEXT NOT NULL,
  "requestId"         TEXT,
  "reservationId"     TEXT,
  "guestId"           TEXT,
  "propertyId"        TEXT NOT NULL,
  "text"              TEXT NOT NULL,
  "rating"            INTEGER,
  "sentiment"         "FeedbackSentiment",
  "issueTypes"        TEXT[] DEFAULT ARRAY[]::TEXT[],
  "isComplaint"       BOOLEAN,
  "summary"           TEXT,
  "suggestedReply"    TEXT,
  "classifyStatus"    "FeedbackClassification" NOT NULL DEFAULT 'PENDING',
  "classifyTries"     INTEGER NOT NULL DEFAULT 0,
  "classifyError"     TEXT,
  "nextClassifyAt"    TIMESTAMP(3),
  "lockedUntil"       TIMESTAMP(3),
  "ticketId"          TEXT,
  "bellNotifiedAt"    TIMESTAMP(3),
  "teamEmailedAt"     TIMESTAMP(3),
  "teamEmailAttempts" INTEGER NOT NULL DEFAULT 0,
  "nextEmailAt"       TIMESTAMP(3),
  "emailError"        TEXT,
  "createdAt"         TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"         TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX IF NOT EXISTS "Feedback_reservationId_key" ON "Feedback" ("reservationId");
CREATE UNIQUE INDEX IF NOT EXISTS "Feedback_ticketId_key" ON "Feedback" ("ticketId");
CREATE UNIQUE INDEX IF NOT EXISTS "Feedback_source_externalId_key" ON "Feedback" ("source", "externalId");
CREATE INDEX IF NOT EXISTS "Feedback_propertyId_createdAt_idx" ON "Feedback" ("propertyId", "createdAt");
CREATE INDEX IF NOT EXISTS "Feedback_classifyStatus_nextClassifyAt_idx" ON "Feedback" ("classifyStatus", "nextClassifyAt");

CREATE TABLE IF NOT EXISTS "TwilioInboundEvent" (
  "messageSid"  TEXT PRIMARY KEY,
  "signature"   TEXT NOT NULL,
  "status"      TEXT NOT NULL DEFAULT 'RECEIVED',
  "receivedAt"  TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "completedAt" TIMESTAMP(3)
);
CREATE INDEX IF NOT EXISTS "TwilioInboundEvent_receivedAt_idx" ON "TwilioInboundEvent" ("receivedAt");

-- Added after review. ADD COLUMN IF NOT EXISTS also upgrades a database where an earlier version of this file ran.
ALTER TABLE "FeedbackSend"
  ADD COLUMN IF NOT EXISTS "deliveryStatus"    TEXT,
  ADD COLUMN IF NOT EXISTS "deliveryErrorCode" TEXT,
  ADD COLUMN IF NOT EXISTS "deliveredAt"       TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "statusUpdatedAt"   TIMESTAMP(3);
ALTER TABLE "Feedback"
  ADD COLUMN IF NOT EXISTS "ticketTries"  INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "nextTicketAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "bellTries"    INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "nextBellAt"   TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "alertCount"   INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "TwilioInboundEvent"
  ADD COLUMN IF NOT EXISTS "fromPhone"    TEXT,
  ADD COLUMN IF NOT EXISTS "text"         TEXT,
  ADD COLUMN IF NOT EXISTS "repliedToSid" TEXT,
  ADD COLUMN IF NOT EXISTS "retryTries"   INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "nextRetryAt"  TIMESTAMP(3);
CREATE INDEX IF NOT EXISTS "TwilioInboundEvent_status_nextRetryAt_idx" ON "TwilioInboundEvent" ("status", "nextRetryAt");

DO $$ BEGIN
  ALTER TABLE "FeedbackRequest" ADD CONSTRAINT "FeedbackRequest_remindersSent_check" CHECK ("remindersSent" BETWEEN 0 AND 2);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "FeedbackSend" ADD CONSTRAINT "FeedbackSend_sequence_check" CHECK ("sequence" BETWEEN 0 AND 2);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "Feedback" ADD CONSTRAINT "Feedback_rating_check" CHECK ("rating" IS NULL OR "rating" BETWEEN 1 AND 5);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "FeedbackRequest" ADD CONSTRAINT "FeedbackRequest_reservationId_fkey" FOREIGN KEY ("reservationId") REFERENCES "Reservation" ("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "FeedbackRequest" ADD CONSTRAINT "FeedbackRequest_guestId_fkey" FOREIGN KEY ("guestId") REFERENCES "Guest" ("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "FeedbackRequest" ADD CONSTRAINT "FeedbackRequest_propertyId_fkey" FOREIGN KEY ("propertyId") REFERENCES "Property" ("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "FeedbackSend" ADD CONSTRAINT "FeedbackSend_requestId_fkey" FOREIGN KEY ("requestId") REFERENCES "FeedbackRequest" ("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "Feedback" ADD CONSTRAINT "Feedback_requestId_fkey" FOREIGN KEY ("requestId") REFERENCES "FeedbackRequest" ("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "Feedback" ADD CONSTRAINT "Feedback_reservationId_fkey" FOREIGN KEY ("reservationId") REFERENCES "Reservation" ("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "Feedback" ADD CONSTRAINT "Feedback_guestId_fkey" FOREIGN KEY ("guestId") REFERENCES "Guest" ("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "Feedback" ADD CONSTRAINT "Feedback_propertyId_fkey" FOREIGN KEY ("propertyId") REFERENCES "Property" ("id") ON DELETE RESTRICT ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "Feedback" ADD CONSTRAINT "Feedback_ticketId_fkey" FOREIGN KEY ("ticketId") REFERENCES "Ticket" ("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

ALTER TABLE "GuestMessagingPreference" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "FeedbackRequest" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "FeedbackSend" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "Feedback" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "TwilioInboundEvent" ENABLE ROW LEVEL SECURITY;

COMMIT;
