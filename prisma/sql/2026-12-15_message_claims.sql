-- One row per automated message, so concurrent jobs cannot send it twice.
-- Additive only: one new table. Safe to run more than once. Apply BEFORE deploying the code:
-- without it, booking confirmations, pre-arrival, check-out, thank-you and ticket-resolved messages are not sent.
-- Server-only table: RLS on with no policies.
BEGIN;

CREATE TABLE IF NOT EXISTS "MessageClaim" (
  "key"       TEXT PRIMARY KEY,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);

ALTER TABLE "MessageClaim" ENABLE ROW LEVEL SECURITY;

COMMIT;
