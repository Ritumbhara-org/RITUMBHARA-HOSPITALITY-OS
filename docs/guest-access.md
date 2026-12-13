# Guest access details: who gets what

| Item | WhatsApp | Guest portal |
|---|---|---|
| Address, dates, check-in times | Number points to one booking | Booking link |
| Wi-Fi | One booking, from 24 h before check-in to check-out | The same, plus a WhatsApp code to the booking's number |
| Gate code, door PIN, check-in guide | The same, from 2 h before check-in, plus the booking reference | Never |
| Membership points, referral code, joining | Not in chat | WhatsApp code |

When a number points to more than one booking, nothing is shared and staff get a check ticket.

## Booking reference

The guest sends either the OS reference (`RB-XXXXXXXX`, shown on the Reservations screen) or the channel reservation code Hostex holds. Five wrong tries lock that booking for that number. To unlock, delete its `BookingAccessCheck` row.

## Arrival-day Wi-Fi message

Template `arrival_wifi` (category: Utility). Variables: `{{1}}` first name, `{{2}}` room and property, `{{3}}` network, `{{4}}` password.

Suggested body:

```
Hi {{1}}, welcome! Your Wi-Fi for {{2}}:
Network: {{3}}
Password: {{4}}
Reply WIFI any time during your stay to get this again.
```

It goes once, on the check-in date, 10:00 to 20:00 IST. Booking confirmation and pre-arrival messages never carry Wi-Fi details.

## Configuration

| Variable | Use |
|---|---|
| `ARRIVAL_WIFI_ENABLED` | `true` switches the message on |
| `ARRIVAL_WIFI_TEMPLATE_SID` | Content SID of the approved template |
| `BOOKING_CODE_SECRET` | Optional, 32+ characters. Defaults to `ADMIN_SESSION_SECRET`. Changing it changes every OS reference |

Also needed: the existing Twilio variables, `TWILIO_WEBHOOK_URL` or `TWILIO_STATUS_CALLBACK_URL`, and the OTP template used by member sign-in.

## Rollout

1. Apply `prisma/sql/2026-12-14_access_verification.sql` before deploying.
2. Deploy. Check portal verification with a team member's test booking.
3. Get the template approved, set its SID.
4. Schedule `GET /api/cron/arrival-wifi` every 15 minutes with `Authorization: Bearer <CRON_SECRET>`.
5. Set `ARRIVAL_WIFI_ENABLED=true`.

## Hostex guest mismatches

Guests → Check Hostex guests. Opening the page changes nothing. A correction moves one booking to a new guest record.

## Portal, free text and repeated sends

- The booking link alone shows the property and directions. Name, room and dates need the code sent to the booking's phone. Raising a request does not.
- Entry codes belong in the gate, door and Wi-Fi fields. Lines with a code are removed from check-out replies, ticket resolution messages and AI prompts, and broadcasts to guests that carry one are refused. The check is pattern based and can miss unusual wording.
- Booking references: the OS code or the whole Hostex reservation code.
- Automated booking and resolution messages are claimed in `MessageClaim` before sending (`prisma/sql/2026-12-15_message_claims.sql`). Apply that file before deploying.
