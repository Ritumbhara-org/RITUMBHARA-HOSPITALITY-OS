-- Booking-reference checks before gate and door codes, and the arrival-day Wi-Fi send log.
-- Additive only: two new tables. Safe to run more than once. Apply BEFORE deploying the code.
-- Server-only tables: RLS on with no policies.
BEGIN;

CREATE TABLE IF NOT EXISTS "BookingAccessCheck" (
  "id"             TEXT PRIMARY KEY,
  "reservationId"  TEXT NOT NULL REFERENCES "Reservation"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "phone"          TEXT NOT NULL,
  "failedAttempts" INTEGER NOT NULL DEFAULT 0,
  "verifiedAt"     TIMESTAMP(3),
  "lockedAt"       TIMESTAMP(3),
  "createdAt"      TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"      TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX IF NOT EXISTS "BookingAccessCheck_reservationId_phone_key" ON "BookingAccessCheck"("reservationId", "phone");

CREATE TABLE IF NOT EXISTS "ArrivalWifiSend" (
  "id"             TEXT PRIMARY KEY,
  "reservationId"  TEXT NOT NULL REFERENCES "Reservation"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "status"         TEXT NOT NULL,
  "attempts"       INTEGER NOT NULL DEFAULT 0,
  "providerSid"    TEXT,
  "deliveryStatus" TEXT,
  "error"          TEXT,
  "claimedAt"      TIMESTAMP(3),
  "sentAt"         TIMESTAMP(3),
  "createdAt"      TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"      TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX IF NOT EXISTS "ArrivalWifiSend_reservationId_key" ON "ArrivalWifiSend"("reservationId");
CREATE INDEX IF NOT EXISTS "ArrivalWifiSend_providerSid_idx" ON "ArrivalWifiSend"("providerSid");

ALTER TABLE "BookingAccessCheck" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "ArrivalWifiSend" ENABLE ROW LEVEL SECURITY;

COMMIT;
