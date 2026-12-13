-- Week 8: later messages about a stay, kept next to the original feedback. Additive only. Safe to run more than once.
-- Apply AFTER 2026-12-16_feedback_review.sql and BEFORE deploying the code. Server-only: RLS on with no policies.
BEGIN;

ALTER TABLE "Feedback" ADD COLUMN IF NOT EXISTS "repeats" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "Feedback" ADD COLUMN IF NOT EXISTS "lastRepeatAt" TIMESTAMP(3);

CREATE TABLE IF NOT EXISTS "FeedbackUpdate" (
  "id"             TEXT PRIMARY KEY,
  "feedbackId"     TEXT NOT NULL REFERENCES "Feedback"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "sequence"       INTEGER NOT NULL,
  "source"         "FeedbackSource" NOT NULL,
  "externalId"     TEXT,
  "kind"           TEXT NOT NULL DEFAULT 'ADDITION' CHECK ("kind" IN ('ADDITION', 'CORRECTION')),
  "text"           TEXT NOT NULL,
  "rating"         INTEGER,
  "senderVerified" BOOLEAN NOT NULL,
  "contentHash"    TEXT NOT NULL,
  "repeats"        INTEGER NOT NULL DEFAULT 0,
  "lastRepeatAt"   TIMESTAMP(3),
  "flags"          TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  "sentiment"      "FeedbackSentiment",
  "summary"        TEXT,
  "isComplaint"    BOOLEAN,
  "lockedUntil"    TIMESTAMP(3),
  "processedAt"    TIMESTAMP(3),
  "createdAt"      TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX IF NOT EXISTS "FeedbackUpdate_externalId_key" ON "FeedbackUpdate" ("externalId");
CREATE UNIQUE INDEX IF NOT EXISTS "FeedbackUpdate_feedbackId_sequence_key" ON "FeedbackUpdate" ("feedbackId", "sequence");
CREATE UNIQUE INDEX IF NOT EXISTS "FeedbackUpdate_feedbackId_contentHash_key" ON "FeedbackUpdate" ("feedbackId", "contentHash");
CREATE INDEX IF NOT EXISTS "FeedbackUpdate_processedAt_createdAt_idx" ON "FeedbackUpdate" ("processedAt", "createdAt");
ALTER TABLE "FeedbackUpdate" ENABLE ROW LEVEL SECURITY;

COMMIT;
