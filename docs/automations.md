# Scheduled automations

`GET /api/cron/automations` (`lib/events/cron.ts`) does four things. Each works on its own, so one failing does not stop the others.

| Part | When (India time) | What | Switch |
|---|---|---|---|
| Checkout instructions | 07:00 to 09:59 | Guests who are checked in and leave today | `AUTOMATION_GUEST_MESSAGES` |
| Arrival instructions | 10:00 to 19:59 | Confirmed bookings arriving today or tomorrow | `AUTOMATION_GUEST_MESSAGES` |
| Ticket deadlines | Every run | Late tickets become `ESCALATED`; bell alert, and the WhatsApp alert to managers | `TICKET_ALERTS_START_AT` |
| Stays not checked out | 12:00 to 19:59, once a day | One bell alert with the number. Nobody is checked out | None |

**Both switches are off until they are set**, so deploying this sends nothing. While the messages are off, each run still counts who would get one.

## Settings (Vercel, Production)

| Variable | Value |
|---|---|
| `AUTOMATION_GUEST_MESSAGES` | `on`. Anything else is off |
| `TICKET_ALERTS_START_AT` | `YYYY-MM-DD`. Tickets created before it are never escalated. Use the day you switch it on, so the old ones do not all alert at once |
| `CRON_SECRET` | Already set. Without it every call is refused |

Arrival instructions also go out when a booking for today or tomorrow comes in (`lib/whatsapp/listeners.ts`). That does not depend on the switch. Both paths share one claim per booking, so a guest gets the message once.

## Schedule

- `vercel.json` runs it twice a day: about 07:30 to 08:30 IST (checkout) and 13:30 to 15:00 IST (the rest). Vercel Hobby allows one run a day per entry and does not keep to the minute.
- Ticket deadlines need more than that. Add a job on cron-job.org: every 15 minutes, `Authorization: Bearer <CRON_SECRET>`. Running both is safe.

Vercel reads a changed setting only in a new deployment: **redeploy after switching anything on or off**.

To check before switching on: call it with `?dryRun=1`. It returns the counts and writes nothing.

## Rules

- **Once per booking.** A claim in `MessageClaim` is taken before sending. If the server stops in the middle, that message is missed rather than sent twice.
- **Retries.** A refused message is tried again by the next run, three times at most (`gave_up`).
- **Opt-outs.** A guest who opted out gets neither message. If the opt-outs cannot be read, nothing is sent.
- **One run at a time.** A second one answers `busy`. A lock left by a crash expires after 5 minutes.
- **Log.** Every run adds a `SyncLog` row with source `AUTOMATIONS`. No new row means nothing is calling it. `PARTIAL` with no `completedAt` means it was cut off.
- **Failures** answer 500, so the scheduler shows them.

`/api/cron/escalate-tickets` passes an unaccepted ticket to the next person three times at most, on its first day only.

## Stays nobody checked out

The Hostex sync marks a booking `CHECKED_IN` once its check-in time has passed and then leaves the status to staff. If nobody presses Check Out it stays that way. `/operations/backlog` lists these stays. A passed date is not proof that the guest left, so nothing closes them automatically.

`scripts/reconcile-stays.ts` closes the ones a person has confirmed. It changes the booking's status only: no message, points, room or task. Their loyalty is put on hold (`lib/loyalty/hold.ts`), every change is logged in `LoyaltyAuditLog` as `STAY_CLOSED_LATE`, and a batch can be undone.
