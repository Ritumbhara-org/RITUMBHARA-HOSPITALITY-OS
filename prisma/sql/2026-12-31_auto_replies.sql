-- Automatic replies to guest questions (lib/brain/auto.ts). Run once, before the code that uses it. Adds two new tables; changes nothing else.
-- With no row in "AutoReplySetting" the feature is off. Server-only: RLS on with no policies.
CREATE TABLE IF NOT EXISTS "AutoReplySetting" (
  "id"        TEXT NOT NULL PRIMARY KEY,
  "mode"      TEXT NOT NULL DEFAULT 'OFF' CHECK ("mode" IN ('OFF', 'WATCH', 'ON')),
  "updatedBy" TEXT,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS "AutoReply" (
  "id"              TEXT NOT NULL PRIMARY KEY,
  "messageId"       TEXT NOT NULL,
  "conversationId"  TEXT NOT NULL,
  "unitId"          TEXT,
  "mode"            TEXT NOT NULL,
  "outcome"         TEXT NOT NULL,
  "left"            TEXT,
  "question"        TEXT NOT NULL,
  "reply"           TEXT,
  "brainQuestionId" TEXT,
  "createdAt"       TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX IF NOT EXISTS "AutoReply_messageId_key" ON "AutoReply" ("messageId");
CREATE INDEX IF NOT EXISTS "AutoReply_createdAt_idx" ON "AutoReply" ("createdAt");
CREATE INDEX IF NOT EXISTS "AutoReply_conversationId_createdAt_idx" ON "AutoReply" ("conversationId", "createdAt");
ALTER TABLE "AutoReplySetting" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "AutoReply" ENABLE ROW LEVEL SECURITY;
