-- Week 9: ties a cleaning task to the booking it is for, and gives it a due time. Additive only: three nullable
-- columns, one unique index, one foreign key. No row is inserted, updated or deleted. Safe to run more than once.
-- Apply BEFORE deploying the code: without the columns /operations, /units and staff WhatsApp commands fail.
-- The code that is live today keeps working after it. RLS on "HousekeepingTask" is already on and is not touched.
--
-- Existing tasks keep NULL in all three columns. A unique index allows any number of NULLs.
BEGIN;

-- Gives up instead of making the app wait if the table is busy. Nothing is changed then; run it again.
SET LOCAL lock_timeout = '5s';

ALTER TABLE "HousekeepingTask" ADD COLUMN IF NOT EXISTS "reservationId"    TEXT;
ALTER TABLE "HousekeepingTask" ADD COLUMN IF NOT EXISTS "dueAt"            TIMESTAMP(3);
ALTER TABLE "HousekeepingTask" ADD COLUMN IF NOT EXISTS "overdueAlertedAt" TIMESTAMP(3);

CREATE UNIQUE INDEX IF NOT EXISTS "HousekeepingTask_reservationId_key" ON "HousekeepingTask" ("reservationId");

DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'HousekeepingTask_reservationId_fkey' AND conrelid = '"HousekeepingTask"'::regclass
  ) THEN
    ALTER TABLE "HousekeepingTask" ADD CONSTRAINT "HousekeepingTask_reservationId_fkey"
      FOREIGN KEY ("reservationId") REFERENCES "Reservation"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;

COMMIT;

-- Check (read-only). Before the new code creates any task, "linked" and "with_due" must be 0:
-- SELECT count(*) AS total, count("reservationId") AS linked, count("dueAt") AS with_due FROM "HousekeepingTask";
