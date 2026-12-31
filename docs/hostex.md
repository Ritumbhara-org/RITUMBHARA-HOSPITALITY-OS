# Hostex integration

Hostex is the channel manager for the Airbnb / Booking.com / Agoda listings. The OS connects to its OpenAPI v3.

## What syncs

| Direction | What | How |
|---|---|---|
| Hostex → OS | New, changed and cancelled bookings (with guest, amount, paid, OTA source) | Webhook `/api/hostex/webhook`, live |
| Hostex → OS | Guest messages from every OTA, into the unified inbox | Webhook (`message_created`) |
| Hostex → OS | Safety net for dropped webhooks | Cron `/api/cron/hostex-sync` |
| Hostex → OS | Availability (open / closed) and nightly price + min stay, next 90 nights, read-only | Cron `/api/cron/hostex-calendar`, daily, into `HostexCalendarDay` |
| OS → Hostex | Inbox replies, delivered by Hostex on the guest's OTA | `sendReply` in `lib/inbox/service.ts` |
| Hostex → OS | Single nights opened/closed and price pushes, for the OS calendar | Webhook (`property_availability_updated`, `listing_calendar_updated`) |
| OS → Hostex | Prices and open/closed nights changed on `/calendar` | Only when `HOSTEX_CALENDAR_EDIT=true` |
| OS → Hostex | Direct bookings made in the OS, and their cancellation | Only when `HOSTEX_CALENDAR_EDIT=true` |

Bookings only sync for Hostex properties linked to an OS unit (`Unit.hostexPropertyId`). If the same stay already exists
(entered by hand, or from the old Intellistay sync: same unit, same check-in day) it is linked, not duplicated.
Once a guest is checked in/out in the OS, Hostex no longer changes that booking's status. Cancellations always apply.
"Hostex Direct" bookings count as direct bookings for loyalty (2X).

## Setup

1. **Database**: run `prisma/sql/2026-11-29_hostex_integration.sql` and `prisma/sql/2026-11-29_hostex_webhook_registration.sql`
   in the Supabase SQL editor.
2. **Token**: Hostex → Settings → OpenAPI (hostex.io/app/api/open-api) → API tab → "+ Add new". Copy the token.
3. **Vercel env** (project `ritumbhara-hospitality-os-q6er`, Production):
   - `HOSTEX_ACCESS_TOKEN` = the token
   - optional: `HOSTEX_CHECKIN_TIME` (default `14:00`), `HOSTEX_CHECKOUT_TIME` (default `11:00`)
4. **Deploy**, then link units: `vercel env pull .env.local && npx tsx scripts/hostex-map.ts`
   (check the suggestions, then `--apply`, or `--set <hostexPropertyId>=<unitId>`).
5. **Webhook**: nothing to do by hand. The first cron run (step 6) registers `https://<os-domain>/api/hostex/webhook`
   with Hostex through the API and stores the secret Hostex returns (table `HostexWebhookRegistration`); Hostex's
   web portal never shows a webhook's secret. Delete any webhook you added for this URL in the Hostex portal, or
   Hostex will call the OS twice and the portal copy will be refused (401).
   Override the URL with `HOSTEX_WEBHOOK_URL`. To manage the webhook by hand instead, set `HOSTEX_WEBHOOK_SECRET`;
   the OS then skips registration and uses that secret.
   To re-register (new secret), delete the webhook in Hostex and the row in `HostexWebhookRegistration`.
6. **Cron**: Vercel runs `/api/cron/hostex-sync?conversations=100` daily (06:00–06:59 UTC on Hobby; Vercel sends the CRON_SECRET header itself). Each run pulls the newest 100 bookings, the cancellations and the newest guest chats into the inbox, and stops before the 60 s limit. Run it by hand from Vercel → Settings → Cron Jobs → Run. For a 15-minute safety net, also call it from cron-job.org with `Authorization: Bearer <CRON_SECRET>`.

Check `SyncLog` rows with `source = 'HOSTEX'` for results; unlinked properties are counted in its `error` field.

## Calendar and rates: the daily copy (read-only)

`/api/cron/hostex-calendar?days=90` runs daily (06:15 UTC, 11:45 IST) and copies, for every Hostex property and each
of the next N nights (max 365), whether the night is open on Hostex and the nightly price and minimum stay into
`HostexCalendarDay` (one row per property and night, `unitId` set for linked units). It only calls
`GET /availabilities` and `POST /listings/calendar` (a read; Hostex uses POST to pass the listing list). It never
changes prices, availability or restrictions on Hostex.

- `available = false` means booked or blocked; join `Reservation` on unit + night to tell which.
- The price is the Airbnb listing's price when the property has one, else Booking.com, Agoda, then Hostex Direct
  (`priceChannel`, `listingId`, `currency` say which).
- If Hostex returns no price for a night, the last stored price is kept.
- Setup: run `prisma/sql/2026-12-10_hostex_calendar.sql` in the Supabase SQL editor once. Results: `SyncLog` rows
  with `source = 'HOSTEX_CALENDAR'`.

## OS calendar (`/calendar`)

All units on Hostex in one grid: bookings, open/closed nights, price, minimum stay and open units per night.

- **Reading**: opening the page or changing dates copies those nights from Hostex (`lib/hostex/calendar-live.ts`, at most
  once a minute). The webhook then keeps single nights current, and the page re-reads the OS every 30 seconds.
  A price changed directly on an OTA raises no Hostex event; it shows after the next copy, if Hostex has it.
- **Editing** (`lib/hostex/calendar-edit.ts`): prices per channel and open/closed for all channels, by unit, dates and
  weekday. The person reviews old and new values, read live, before anything is sent. If Hostex changed in between,
  nothing is sent and the new list is shown.
- Booked nights (OS or Hostex) are never opened or closed. Prices are whole rupees from 300 to 200000.
- Hostex queues changes, so the OS reads them back. "Confirmed" means Hostex shows the new value, not that the OTA does.
- Hostex's API can't change prices for MakeMyTrip/Goibibo, Hostex Direct and other channels not in `PRICE_WRITABLE`.
- Every change is stored in `HostexCalendarChange` (who, old value, new value, result) before it is sent.

- Tapping a booking shows contact, stay, channel and payout. Commission is read live from Hostex and not stored. Net
  payout is the stay's rate minus commission; tax or fees a channel withholds are not in Hostex.

**New Booking** (calendar and reservations, `lib/reservations/new-booking.ts`) offers only units with no booking or long
stay in the OS and open on Hostex for every night. Saving checks again, then creates the booking in Hostex
(`lib/hostex/direct-booking.ts`) with guest, contact, dates, guests, amount, amount received and notes. Needs
`HOSTEX_CALENDAR_EDIT=true`. The OS booking id is Hostex's `channel_id`, so trying again never adds a second one.
If Hostex refuses it, the nights are closed instead and the booking on the calendar offers "Send details to Hostex".
Cancelling a booking the OS made also cancels it in Hostex. Channel bookings are never cancelled from the OS. Nights
the OS closed separately are not reopened: open them on the calendar.

To turn editing on: run `prisma/sql/2026-12-31_hostex_calendar_changes.sql` in the Supabase SQL editor, then set
`HOSTEX_CALENDAR_EDIT=true` in Vercel (Production) and redeploy. Remove the variable and redeploy to go back to view-only.

## Notes

- Hostex never redelivers a failed webhook, which is why the cron exists. Duplicate deliveries are dropped by `event_id`.
- Sending a message through Hostex is not idempotent, so a failed send is never retried automatically.
- Message throttle per thread: 5 per 5 s, 10 per minute.
- Hostex returns errors as HTTP 200 with `error_code` in the body; `lib/hostex/client.ts` checks the body.
