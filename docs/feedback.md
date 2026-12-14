# Guest feedback and complaints

After checkout the guest gets one WhatsApp message asking for feedback. Feedback comes in on WhatsApp or on the guest portal (`/stay/<bookingId>`). Groq classifies it. A complaint becomes one ticket, one bell alert and one email to the team. Everything is on `/feedback`.

The feature is **off** until `FEEDBACK_ENABLED=true` and nothing below is missing. `/feedback` shows what is missing.

## How it works

1. A stay is eligible when it is `CHECKED_OUT`, or still `CHECKED_IN` two hours after checkout time, and checkout was on or after `FEEDBACK_START_AT` and within the last 3 days. A date-only checkout counts as 12:00 IST.
2. The "checked out" button raises an event that creates the request. `/api/cron/feedback` finds the rest.
3. Messages go out only between 10:00 and 20:00 IST.
4. A reminder is sent only when the guest taps **Remind me in 1 day**. At most two. The second one has no remind button.
5. **Never remind me** is stored against the phone number and applies to all future bookings. It works even if the feature is off.
6. One feedback per booking. Every later message is kept with it (see Later messages). A theft, safety or injury message raises the ticket to Critical and alerts the team again.
7. The AI's suggested reply is stored for staff. It is never sent.
8. Complaint tickets are `GUEST_COMPLAINT`, unassigned, and never message the guest. Guest chat cannot reopen them.
9. A request shows **Delivery not confirmed** until WhatsApp reports the message delivered or the guest answers.

While the feature is on, it replaces the old post-stay thank-you message.

| Situation | What happens |
|---|---|
| Twilio refuses a send | Retried after 30 minutes, 3 tries in total |
| Send times out or the network fails | Not resent, to avoid a duplicate. Shown on `/feedback` |
| AI is down or returns bad JSON | A ticket is raised at once unless the feedback is plainly praise. Classification is retried up to 5 times and then updates the ticket |
| WhatsApp reports undelivered or failed | Request shows Failed with the Twilio error code. Not resent |
| A guest message cannot be saved | Kept and retried up to 8 times by the cron. Then a bell alert |
| Ticket or bell alert fails | Retried up to 8 times, without holding up other complaints |
| Complaint email fails | 5 tries. Then a bell alert |

## Routes

| Route | Access | Purpose |
|---|---|---|
| `POST /api/whatsapp/webhook` | Twilio signature | Buttons and replies (and everything it did before) |
| `POST /api/whatsapp/status` | Twilio signature | Delivery status of feedback messages |
| `GET /api/cron/feedback` | `Authorization: Bearer CRON_SECRET` | New requests, due messages, retries |
| `POST /api/stay/[id]/feedback` | Booking link | `{ "text": "...", "rating": 1-5 }`, within 30 days of checkout |
| `/feedback` | Admin | Dashboard |

## Webhook security

`TWILIO_WEBHOOK_URL` must be exactly the URL in the Twilio console under **When a message comes in**: scheme, host, path, trailing slash and query string. With a wrong or missing value, every inbound message is refused with 403, including staff commands.

- `TWILIO_SIGNATURE_MODE` unset or `enforce` (default): bad or missing signatures get 403.
- `TWILIO_SIGNATURE_MODE=log`: for diagnosing a URL mismatch only. Unverified messages are recorded and nothing else happens. The feedback feature stays off.

Each `MessageSid` is processed once. If it is missing, or cannot be recorded, the message is logged as `QUARANTINED`, nothing runs, and the sender is asked to send it again. The records are kept, so an old message cannot be replayed.

Delivery callbacks go to `/api/whatsapp/status` on the same host as `TWILIO_WEBHOOK_URL`. Set `TWILIO_STATUS_CALLBACK_URL` only if it must differ. Nothing needs setting in the Twilio console: the URL is sent with each message.

If `GUEST_MESSAGES_ASK_URL` and `GUEST_MESSAGES_API_SECRET` are also set, check that Guest Messages behaves as you expect before going live.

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
| `TWILIO_STATUS_CALLBACK_URL` | Optional. See Webhook security |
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

On cron-job.org: `GET https://<your-os-domain>/api/cron/feedback` every 5 minutes (safety re-alerts depend on it), header `Authorization: Bearer <CRON_SECRET>`. It is safe if two runs overlap.

## Rollout

1. Run `prisma/sql/2026-12-13_guest_feedback.sql` in the Supabase SQL editor. It only adds tables, types, columns and indexes, and can be run twice. Run it before deploying, or inbound messages are quarantined. Run it again if an earlier version of the file was run.
2. Set `TWILIO_WEBHOOK_URL` and check `TWILIO_AUTH_TOKEN`, before deploying.
3. Deploy.
4. Send a WhatsApp message to the number and check it is answered. If it gets 403, the URL does not match.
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

## Guest portal form (no WhatsApp code)

`POST /api/stay/<booking id>/feedback`, shown on `/stay/<booking id>`. A guest who has left can complain without verifying their number.

- Open when `FEEDBACK_ENABLED=true` and `FEEDBACK_START_AT` is set. It does not need Twilio or the message templates.
- Open for `CHECKED_OUT` stays, and for `CHECKED_IN` or `CONFIRMED` stays past checkout time, for 30 days. `CONFIRMED` ones are flagged, because nobody marked the stay.
- One `Feedback` per booking. Anything sent later is kept as a `FeedbackUpdate` (see below).
- 20 tries per address and 10 per booking each hour (a sender who verified has a separate booking allowance). Slots are kept in `MessageClaim` (hashed) and cleared daily. If that table cannot be reached, the form stays open without the limit.
- The reply says only that it was received, or why not. Nothing is sent to the guest.
- Flags (link, payment details, asking for codes, repeated text, unclear identity, second attempt, rating against words, not classified) show as **Needs review** on the Feedback page. A flag never holds a complaint back.
- Apply `prisma/sql/2026-12-16_feedback_review.sql` and `2026-12-17_feedback_updates.sql` before deploying.

## Later messages (`lib/feedback/updates.ts`)

Someone else with the booking link may write first, so nothing later is refused or edited into the original.

- The first message stays as written. Later ones, from the web or WhatsApp, are numbered rows marked addition or correction, with their source and whether the number was verified.
- The same words again are counted ("sent again"), not stored twice.
- One ticket per stay. A later problem goes on it, or creates it. A later message can raise priority or reopen for safety or theft. It cannot lower priority, close a ticket or withdraw a complaint.
- Every new message, other than a question, puts the stay back in **Needs review**. Disagreement with the first message, mixed verified and unverified senders, corrections, links and payment details are marked.
- The team is emailed again for urgent messages, a higher priority, and the first three later problems.
- Every later WhatsApp message about that stay is saved. One that looks like a question is saved as such, still goes to the normal chat, raises nothing and does not stop reminders.
- Messages arriving together are saved one after the other. None is dropped.

## What stops the WhatsApp messages

| Feedback | Ask and reminders |
|---|---|
| WhatsApp, or web after number verification | Stop |
| Web without verification | Carry on. The request shows **Unverified web feedback** |

Unverified web feedback is still saved, ticketed and sent to the team. **Never remind me** and the two-reminder limit always win. A message already handed to Twilio cannot be recalled.

## Which stay a WhatsApp message belongs to (`lib/feedback/stay-match.ts`)

- A reply to our message goes to that stay, unless a newer stay started after it ended.
- While the guest is in a stay, messages go to the live chat.
- Otherwise a **Share Feedback** tap in the last 48 hours decides, then the stay that ended last.
- If it is not clear (two stays ending within 3 days, an old quoted message, a newer request), nothing is guessed. The team gets a bell alert, urgent ones also an email, and the guest is told the message was passed on. Staff match it by hand from the inbox.

## Urgent messages and Needs review

Exact behaviour for team commands, job closing and safety replies: [task-commands.md](task-commands.md). (`lib/safety/`)

Runs on the Twilio webhook, before the feedback, lead bot and chat code, for every sender and whether or not `FEEDBACK_ENABLED` is on. The Meta webhook runs the same safety steps (`inbound.ts`), but not feedback or opt-out handling, so it is not ready to take over.

A guest message that may be about safety gets a fixed reply with 112 and is saved in Needs review. No model answers it.

**Team messages and task commands**
- Safety is checked first (`team-gate.ts`): urgent raises an alert, unclear is held.
- Only an exact `DONE` or `RESOLVE`, alone or with the job's reference (the last four to six characters of its number), closes a job. `ACCEPT` and `START` follow the same rule and close nothing.
- With more than one open job, a reference is required. The reply lists them.
- Anything else from a team member with open work, or that mentions a task, changes nothing and waits in Needs review. So safety does not depend on spotting every emergency.
- Staff words are never sent to a guest. A resolved guest request gets one fixed message.
- Stock alerts and tickets with an open safety alert are closed in the OS.

**Detection**
- Word rules in English, Hindi and Hinglish (`detect.ts`). They work with the AI off.
- A model (`assess.ts`, Groq, 4 s limit, `SAFETY_AI_MODEL` optional) reads messages the rules did not flag as urgent. It can only raise a concern. Message text is sent to Groq.
- Urgent: alert. Ambiguous: Needs review, no alert.
- Test phrases are in `tests/fixtures/safety-phrases.ts`. Add real misses there, without personal details.

**Alerts**
- One incident per sender and kind of emergency while it is being chased. After acknowledgement, after it goes overdue, or for another kind, a new incident opens.
- Fixed reply with 112 and the support number. It says the team was told only if WhatsApp, email or push accepted an alert.
- Sent to the dashboard bell, admin web push, `FEEDBACK_TEAM_EMAIL` and the property's active team numbers. No backup contact. Alerts carry property, room and reference only.
- Re-alerts are due 10, 20 and 30 minutes after the incident opens, overdue at 40. One per scheduler run, so a slow scheduler makes them late.
- Each attempt is saved before sending. One cut off mid-send is marked UNKNOWN, and resent if nothing is known to have got through.
- ACCEPTED means the provider took the message, not that anyone got or read it.

**Acknowledge and resolve**
- Acknowledge: the button on `/feedback`, or WhatsApp `ACK <ref>` from an active team member of that property. `ACCEPT` and Operations board actions do not acknowledge.
- Resolve: on `/feedback`, after acknowledging, with a note. The ticket is closed separately.
- Unresolved cases stay listed, with pages. Resolved ones are under "Show resolved".

**Needs review**
- Unclear stay, possible complaint with no ticket, assistant failure, ambiguous safety wording, voice notes, photos (captioned or not), shared locations, urgent messages from unmatched numbers, team messages that closed no task.
- Stays until staff attach it to a booking or dismiss it with a reason.
- If the stay has an open ticket, staff can add to it or raise a new issue.
- A message from a number that is not on the booking never becomes the guest's feedback.
- Media stays in Twilio; only links are stored. It is not transcribed or checked for urgency unless its caption is.

**Needs**
- `prisma/sql/2026-12-18_safety_and_review.sql`, then `2026-12-19_safety_followup.sql`, run before deploying.
- A scheduler calling `/api/cron/escalate-tickets` or `/api/cron/feedback` every 5 minutes. `vercel.json` does not include one. Without it there are no re-alerts.
