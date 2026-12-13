-- Week 8: staff review of feedback. Additive only. Safe to run more than once.
-- Apply AFTER 2026-12-13_guest_feedback.sql and BEFORE deploying the code.
BEGIN;

ALTER TABLE "Feedback" ADD COLUMN IF NOT EXISTS "senderVerified" BOOLEAN;
ALTER TABLE "Feedback" ADD COLUMN IF NOT EXISTS "reviewReasons" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
ALTER TABLE "Feedback" ADD COLUMN IF NOT EXISTS "reviewedAt" TIMESTAMP(3);
ALTER TABLE "Feedback" ADD COLUMN IF NOT EXISTS "reviewedBy" TEXT;

COMMIT;
