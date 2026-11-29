# Hostex integration

Hostex is the channel manager for the Airbnb / Booking.com / Agoda listings. The OS connects to its OpenAPI v3.

## What syncs

| Direction | What | How |
|---|---|---|
| Hostex → OS | New, changed and cancelled bookings (with guest, amount, paid, OTA source) | Webhook `/api/hostex/webhook`, live |
| Hostex → OS | Guest messages from every OTA, into the unified inbox | Webhook (`message_created`) |
| Hostex → OS | Safety net for dropped webhooks | Cron `/api/cron/hostex-sync` |
| OS → Hostex | Inbox replies, delivered by Hostex on the guest's OTA | `sendReply` in `lib/inbox/service.ts` |
| OS → Hostex | Date blocks for bookings made in the OS | Only when `HOSTEX_PUSH_BLOCKS=true` |

Bookings only sync for Hostex properties linked to an OS unit (`Unit.hostexPropertyId`). If the same stay already exists
(from Intellistay or entered by hand: same unit, same check-in day) it is linked, not duplicated.
Once a guest is checked in/out in the OS, Hostex no longer changes that booking's status. Cancellations always apply.
"Hostex Direct" bookings count as direct bookings for loyalty (2X).

## Setup

1. **Database**: run `prisma/sql/2026-11-29_hostex_integration.sql` in the Supabase SQL editor.
2. **Token**: Hostex → Settings → OpenAPI (hostex.io/app/api/open-api) → API tab → "+ Add new". Copy the token.
3. **Vercel env** (project `ritumbhara-hospitality-os-q6er`, Production):
   - `HOSTEX_ACCESS_TOKEN` = the token
   - `HOSTEX_WEBHOOK_SECRET` = the webhook secret from step 5
   - optional: `HOSTEX_CHECKIN_TIME` (default `14:00`), `HOSTEX_CHECKOUT_TIME` (default `11:00`), `HOSTEX_PUSH_BLOCKS=true`
4. **Deploy**, then link units: `vercel env pull .env.local && npx tsx scripts/hostex-map.ts`
   (check the suggestions, then `--apply`, or `--set <hostexPropertyId>=<unitId>`).
5. **Webhook**: same OpenAPI page → Webhooks tab → "+ Add new" → `https://<os-domain>/api/hostex/webhook`.
   Copy its secret token into `HOSTEX_WEBHOOK_SECRET` and redeploy.
6. **Cron** (cron-job.org, like `/api/cron/sync`): `GET https://<os-domain>/api/cron/hostex-sync` every 15 minutes with
   `Authorization: Bearer <CRON_SECRET>`. Run once with `?pages=5` to backfill the last ~500 bookings.

Check `SyncLog` rows with `source = 'HOSTEX'` for results; unlinked properties are counted in its `error` field.

## Notes

- Hostex never redelivers a failed webhook, which is why the cron exists. Duplicate deliveries are dropped by `event_id`.
- Sending a message through Hostex is not idempotent, so a failed send is never retried automatically.
- Message throttle per thread: 5 per 5 s, 10 per minute.
- Hostex returns errors as HTTP 200 with `error_code` in the body; `lib/hostex/client.ts` checks the body.
