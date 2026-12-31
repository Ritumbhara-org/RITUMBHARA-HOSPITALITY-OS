-- Booking date, commission, guests and cleaning fee from Hostex, for the Analytics tab (lib/analytics/facts.ts).
-- Run once in the Supabase SQL editor. Adds one new table; changes nothing else. Analytics works without it, but shows
-- no commission, net figures or booking window.
-- Server-only table: RLS on with no policies, so the browser (anon/authenticated keys) cannot read or change it.
CREATE TABLE IF NOT EXISTS "ReservationFact" (
  "reservationId" TEXT NOT NULL PRIMARY KEY,
  "bookedAt"      TIMESTAMP(3),
  "cancelledAt"   TIMESTAMP(3),
  "guests"        INTEGER,
  "rateAmount"    DOUBLE PRECISION,
  "commission"    DOUBLE PRECISION,
  "cleaningFee"   DOUBLE PRECISION,
  "updatedAt"     TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
ALTER TABLE "ReservationFact" ENABLE ROW LEVEL SECURITY;
