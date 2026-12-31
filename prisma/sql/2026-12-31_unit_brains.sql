-- Unit brains (lib/brain). Run once. Adds two new tables; changes nothing else.
-- Server-only: RLS on with no policies, so the browser keys cannot read or change them.
CREATE TABLE IF NOT EXISTS "BrainFact" (
  "id"         TEXT NOT NULL PRIMARY KEY,
  "propertyId" TEXT,
  "unitId"     TEXT,
  "topic"      TEXT NOT NULL,
  "text"       TEXT NOT NULL,
  "audience"   TEXT NOT NULL DEFAULT 'GUEST' CHECK ("audience" IN ('GUEST', 'STAFF')),
  "status"     TEXT NOT NULL DEFAULT 'PROPOSED' CHECK ("status" IN ('PROPOSED', 'APPROVED', 'REJECTED')),
  "source"     TEXT NOT NULL DEFAULT 'team',
  "evidence"   TEXT,
  "decidedBy"  TEXT,
  "createdAt"  TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"  TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS "BrainFact_status_unitId_idx" ON "BrainFact" ("status", "unitId");
CREATE INDEX IF NOT EXISTS "BrainFact_propertyId_idx" ON "BrainFact" ("propertyId");
ALTER TABLE "BrainFact" ENABLE ROW LEVEL SECURITY;
CREATE TABLE IF NOT EXISTS "BrainQuestion" (
  "id"         TEXT NOT NULL PRIMARY KEY,
  "unitId"     TEXT,
  "propertyId" TEXT,
  "channel"    TEXT NOT NULL,
  "audience"   TEXT NOT NULL,
  "topic"      TEXT NOT NULL,
  "question"   TEXT NOT NULL,
  "reply"      TEXT,
  "outcome"    TEXT NOT NULL,
  "factIds"    TEXT[] NOT NULL DEFAULT '{}',
  "rating"     TEXT,
  "handledAt"  TIMESTAMP(3),
  "createdAt"  TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS "BrainQuestion_unitId_createdAt_idx" ON "BrainQuestion" ("unitId", "createdAt");
CREATE INDEX IF NOT EXISTS "BrainQuestion_outcome_handledAt_idx" ON "BrainQuestion" ("outcome", "handledAt");
ALTER TABLE "BrainQuestion" ENABLE ROW LEVEL SECURITY;
