# Guest feedback and complaints

After checkout the guest gets one WhatsApp message asking for feedback. Feedback comes in on WhatsApp or on the guest portal (`/stay/<bookingId>`). Groq classifies it. A complaint becomes one ticket, one bell alert and one email to the team. Everything is on `/feedback`.

The feature is **off** until `FEEDBACK_ENABLED=true` and nothing below is missing. `/feedback` shows what is missing.

## How it works

1. A stay is eligible when it is `CHECKED_OUT`, or still `CHECKED_IN` two hours after checkout time, and checkout was on or after `FEEDBACK_START_AT` and within the last 3 days. A date-only checkout counts as 12:00 IST.
2. The "checked out" button raises an event that creates the request. `/api/cron/feedback` finds the rest.
3. Messages go out only between 10:00 and 20:00 IST.
4. A reminder is sent only when the guest taps **Remind me in 1 day**. At most two. The second one has no remind button.
5. **Never remind me** is stored against the phone number and applies to all future bookings. It works even if the feature is off.
6. One feedback per booking. A second WhatsApp message within 30 minutes is added to the first.
7. The AI's suggested reply is stored for staff. It is never sent.
8. Complaint tickets are `GUEST_COMPLAINT`, unassigned, and never message the guest.

While the feature is on, it replaces the old post-stay thank-you message.

| Situation | What happens |
|---|---|
| Twilio refuses a send | Retried after 30 minutes, 3 tries in total |
| Send times out or the network fails | Not resent, to avoid a duplicate. Shown on `/feedback` |
| AI is down or returns bad JSON | 5 tries, then a standard reply. Low ratings and complaint words still raise a ticket |
| Complaint email fails | 5 tries. Then a bell alert |

## Routes

| Route | Access | Purpose |
|---|---|---|
| `POST /api/whatsapp/webhook` | Twilio signature | Buttons and replies (and everything it did before) |
| `GET /api/cron/feedback` | `Authorization: Bearer CRON_SECRET` | New requests, due messages, retries |
| `POST /api/stay/[id]/feedback` | Booking link | `{ "text": "...", "rating": 1-5 }`, once, within 30 days of checkout |
| `/feedback` | Admin | Dashboard |

## Webhook security

`TWILIO_WEBHOOK_URL` must be exactly the URL set in the Twilio console, character for character.

- `TWILIO_SIGNATURE_MODE=log` (default): bad signatures are logged, not refused. Feedback actions are still refused.
- `TWILIO_SIGNATURE_MODE=enforce`: bad signatures get 403.

Each `MessageSid` is processed once. Records are pruned after 30 days by the cleanup cron.

Setting `TWILIO_WEBHOOK_URL` makes signatures checkable. If `GUEST_MESSAGES_ASK_URL` and `GUEST_MESSAGES_API_SECRET` are also set, check that Guest Messages behaves as you expect before going live.

## Environment variables

| Name | Needed for |
|---|---|
| `FEEDBACK_ENABLED` | `true` switches it on |
| `FEEDBACK_START_AT` | `YYYY-MM-DD`. Earlier checkouts are never messaged |
| `FEEDBACK_ASK_TEMPLATE_SID` | First message and first reminder |
| `FEEDBACK_FINAL_TEMPLATE_SID` | Second reminder |
| `FEEDBACK_TEAM_EMAIL` | Team inbox for complaints |
| `FEEDBACK_AI_MODEL` | Optional Groq model |
| `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_WHATSAPP_NUMBER` | Sending (existing) |
| `TWILIO_WEBHOOK_URL`, `TWILIO_SIGNATURE_MODE` | Signature check |
| `GROQ_API_KEY` | Classification (existing) |
| `RESEND_API_KEY`, `INBOX_FROM_EMAIL` | Complaint email |
| `CRON_SECRET` | Scheduler (existing) |
| `NEXT_PUBLIC_APP_URL` | Ticket link in the email (optional) |

`WHATSAPP_PROVIDER` must be unset or `twilio`.

## Twilio templates

In Twilio Console → Messaging → Content Template Builder, create two **Quick reply** templates, category **Utility** (Meta may move them to Marketing).

`feedback_request`

> Hi {{1}}, thank you for staying at {{2}}. How was your stay? Tap Share Feedback or reply here.

| Button | ID |
|---|---|
| Share Feedback | `fb_share` |
| Remind me in 1 day | `fb_remind` |
| Never remind me | `fb_never` |

`feedback_final_reminder`

> Hi {{1}}, one last note from {{2}}. We would love to hear how your stay was. Tap Share Feedback or reply here.

| Button | ID |
|---|---|
| Share Feedback | `fb_share` |
| Never remind me | `fb_never` |

Sample values: `{{1}}` = Priya, `{{2}}` = Villa 65. Submit both for WhatsApp approval. Copy each Content SID (starts `HX`) into the variables above.

## Scheduler

On cron-job.org: `GET https://<your-os-domain>/api/cron/feedback` every 15 minutes, header `Authorization: Bearer <CRON_SECRET>`. It is safe if two runs overlap.

## Rollout

1. Run `prisma/sql/2026-12-13_guest_feedback.sql` in the Supabase SQL editor. It only adds tables, types and indexes, and can be run twice.
2. Deploy.
3. Set `TWILIO_WEBHOOK_URL`, leave the mode on `log`. Send a WhatsApp message to the number and check the logs show no `signature INVALID`.
4. Set `TWILIO_SIGNATURE_MODE=enforce`. Send another and check it still works.
5. Add the templates, email and start date. Add the cron job.
6. Set `FEEDBACK_ENABLED=true`, with `FEEDBACK_START_AT` as today or later.

To switch off: set `FEEDBACK_ENABLED` to `false`.

## Test on a real phone

Use your own number on a test booking.

1. Mark the booking checked out between 10:00 and 20:00 IST. The message arrives.
2. Tap **Remind me in 1 day**. `/feedback` shows the next message time.
3. Tap **Share Feedback**, then send "2 out of 5, the bathroom was dirty".
4. Check `/feedback`, the Operations ticket, the bell and the team inbox.
5. Resolve the ticket. The guest gets nothing.
6. On a second test booking with the same number, tap **Never remind me**. A third booking gets no message.
7. Open `/stay/<bookingId>` for a checked-out booking and submit the form.

## Tests

`npm test` runs the unit and route tests. The database tests need a scratch PostgreSQL with the schema (they delete data):

```
FEEDBACK_TEST_DATABASE_URL=postgresql://... npm test
```
