-- Turn on Row Level Security for every app table in the public schema (Supabase advisor "RLS disabled in public").
-- Safe to run more than once in the Supabase SQL editor. No app code change is needed, before or after.
--
-- Why this does not affect the app:
--   * The app reaches the database only through Prisma (DATABASE_URL / DIRECT_URL), which logs in as "postgres".
--     "postgres" owns every table and has BYPASSRLS, and no table uses FORCE ROW LEVEL SECURITY, so RLS is skipped
--     for it. That covers every page, API route, the Hostex webhook (/api/hostex/webhook) and the daily
--     Hostex sync cron (/api/cron/hostex-sync).
--   * The app does not use supabase-js or the Supabase anon / service_role keys anywhere.
--
-- What it protects against: the Supabase Data API (PostgREST, the "anon" and "authenticated" roles). Those roles
-- already have no USAGE on schema public and no table grants (checked 2026-12-10), so nothing is reachable today.
-- RLS with no policies is a second lock: if a grant is ever added back (for example by a dashboard action or a
-- future Supabase default), every row stays hidden until an explicit policy allows it.
--
-- No policies are created on purpose: no client reads these tables directly, so "deny all" is the right default.
-- New tables: add  ALTER TABLE "<Table>" ENABLE ROW LEVEL SECURITY;  to their prisma/sql script.
--
-- Rollback (per table):  ALTER TABLE "<Table>" DISABLE ROW LEVEL SECURITY;

BEGIN;

-- Fail fast instead of queueing behind a long query and blocking the app (ENABLE RLS takes a brief table lock).
SET LOCAL lock_timeout = '5s';

ALTER TABLE "AgentActionLog"       ENABLE ROW LEVEL SECURITY;
ALTER TABLE "Guest"                ENABLE ROW LEVEL SECURITY;
ALTER TABLE "HkAssignment"         ENABLE ROW LEVEL SECURITY;
ALTER TABLE "HkBonusDecision"      ENABLE ROW LEVEL SECURITY;
ALTER TABLE "HkChecklistArea"      ENABLE ROW LEVEL SECURITY;
ALTER TABLE "HkChecklistTemplate"  ENABLE ROW LEVEL SECURITY;
ALTER TABLE "HkExemption"          ENABLE ROW LEVEL SECURITY;
ALTER TABLE "HkLocation"           ENABLE ROW LEVEL SECURITY;
ALTER TABLE "HkStayRating"         ENABLE ROW LEVEL SECURITY;
ALTER TABLE "HkSubmission"         ENABLE ROW LEVEL SECURITY;
ALTER TABLE "HkTurnover"           ENABLE ROW LEVEL SECURITY;
ALTER TABLE "HkUser"               ENABLE ROW LEVEL SECURITY;
ALTER TABLE "HostexWebhookEvent"   ENABLE ROW LEVEL SECURITY;
ALTER TABLE "HousekeepingTask"     ENABLE ROW LEVEL SECURITY;
ALTER TABLE "InboxConversation"    ENABLE ROW LEVEL SECURITY;
ALTER TABLE "InboxMessage"         ENABLE ROW LEVEL SECURITY;
ALTER TABLE "InventoryItem"        ENABLE ROW LEVEL SECURITY;
ALTER TABLE "LocationKnowledge"    ENABLE ROW LEVEL SECURITY;
ALTER TABLE "LongStayAgreement"    ENABLE ROW LEVEL SECURITY;
ALTER TABLE "LongStayBooking"      ENABLE ROW LEVEL SECURITY;
ALTER TABLE "Membership"           ENABLE ROW LEVEL SECURITY;
ALTER TABLE "Property"             ENABLE ROW LEVEL SECURITY;
ALTER TABLE "Reservation"          ENABLE ROW LEVEL SECURITY;
ALTER TABLE "SyncLog"              ENABLE ROW LEVEL SECURITY;
ALTER TABLE "TeamMember"           ENABLE ROW LEVEL SECURITY;
ALTER TABLE "Ticket"               ENABLE ROW LEVEL SECURITY;
ALTER TABLE "TicketAuditLog"       ENABLE ROW LEVEL SECURITY;
ALTER TABLE "Unit"                 ENABLE ROW LEVEL SECURITY;
ALTER TABLE "WhatsAppMessage"      ENABLE ROW LEVEL SECURITY;

-- Keep the Data API roles locked out of the app schema (already the case; restated so it stays true).
REVOKE ALL ON ALL TABLES    IN SCHEMA public FROM anon, authenticated;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM anon, authenticated;

COMMIT;

-- Check afterwards (expect no rows):
--   SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
--   WHERE n.nspname = 'public' AND c.relkind IN ('r','p') AND NOT c.relrowsecurity;
