-- Hostex webhook created by the OS itself through the API (POST /webhooks).
-- Hostex shows a webhook's secret only once, in the create response, so the OS stores it here.
-- Server-only table: never exposed to the browser.
CREATE TABLE IF NOT EXISTS "HostexWebhookRegistration" (
  "id"          TEXT PRIMARY KEY DEFAULT 'default',
  "webhookId"   INTEGER NOT NULL,
  "url"         TEXT NOT NULL,
  "secretToken" TEXT NOT NULL,
  "createdAt"   TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
ALTER TABLE "HostexWebhookRegistration" ENABLE ROW LEVEL SECURITY;
