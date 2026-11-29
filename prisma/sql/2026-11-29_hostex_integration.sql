-- Hostex channel-manager integration. Same result as `npx prisma db push` for this change.
-- Safe to run once in the Supabase/Postgres SQL editor, BEFORE deploying the code that uses it.

-- Which Hostex property each unit is (set with: npx tsx scripts/hostex-map.ts --apply).
ALTER TABLE "Unit" ADD COLUMN IF NOT EXISTS "hostexPropertyId" INTEGER;
CREATE UNIQUE INDEX IF NOT EXISTS "Unit_hostexPropertyId_key" ON "Unit"("hostexPropertyId");

-- Hostex reservation code on bookings that came from (or were linked to) Hostex.
ALTER TABLE "Reservation" ADD COLUMN IF NOT EXISTS "hostexReservationCode" TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS "Reservation_hostexReservationCode_key" ON "Reservation"("hostexReservationCode");

-- Inbox channel for Hostex chats that have no badge of their own (Hostex Direct, VRBO, Trip.com...).
ALTER TYPE "InboxChannel" ADD VALUE IF NOT EXISTS 'HOSTEX' BEFORE 'EMAIL';

-- Webhook deliveries already handled (dedupe on Hostex's event_id).
CREATE TABLE IF NOT EXISTS "HostexWebhookEvent" (
  "eventId"    TEXT NOT NULL,
  "event"      TEXT NOT NULL,
  "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "HostexWebhookEvent_pkey" PRIMARY KEY ("eventId")
);
CREATE INDEX IF NOT EXISTS "HostexWebhookEvent_receivedAt_idx" ON "HostexWebhookEvent"("receivedAt");
