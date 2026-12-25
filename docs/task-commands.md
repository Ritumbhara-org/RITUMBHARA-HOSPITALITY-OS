# Team commands and safety replies: exact behaviour

Approved 14 December 2026. Tests are in `tests/safety-db.test.ts` and `tests/safety-detect.test.ts`.

## What counts as an open job

For one team member, all of these together:

- every ticket assigned to them that is not Resolved, Verified or Closed (this includes Reopened and Escalated)
- every housekeeping task assigned to them that is not Completed, except one nobody accepted yet that is from before Week 9 (no booking) or whose booking was cancelled or moved to another room
- for front desk and admins, every unassigned points redemption at their property that is not finished

## Commands

A command is the word alone, or the word and one job reference. Capitals and spaces at either end do not matter. Nothing else is a command: no punctuation, no extra words.

The reference is the end of the job number: exactly the four characters the Operations board shows, or the six characters in a WhatsApp reply.

| Sent by a team member | Open jobs | Result |
|---|---|---|
| `DONE` or `RESOLVE` | exactly one, assigned to them | That job closes |
| `DONE` or `RESOLVE` | more than one | Nothing closes. The reply lists the references |
| `DONE` or `RESOLVE` | only an unassigned redemption | Nothing closes. The reply asks for the reference |
| `DONE` or `RESOLVE` | none | "You have no active tasks" |
| `DONE <ref>` | the reference matches one of theirs | That job closes |
| `DONE <ref>` | no match, or matches two | Nothing closes. Needs review |
| `ACCEPT`, `START` (with or without reference) | | Never closes anything |
| `ACCEPT` that picks a housekeeping task | the admin's "Start cleaning" button would refuse it (guest not gone, booking cancelled or moved, not a housekeeper of that property), or it was given to someone else | Nothing changes. The reply says why. Without a reference, a task that can start is picked first |
| Any command that picks a housekeeping task from before Week 9 (no booking) | | Nothing changes. The reply says the old task cannot be changed |
| `COMPLETE`, `noted`, `fixed`, `DONE.`, `Done, ...` | | Nothing closes. Needs review |
| Any other words, including a new issue | has open jobs, or mentions a job | Needs review. No ticket is raised from it |
| Photo or file with no caption | | Needs review. Nothing closes |
| Photo captioned exactly `DONE` or `RESOLVE` | as above for `DONE` | Closes, photo attached |

A housekeeping task must be accepted before it can be closed.

A housekeeping task from before Week 9 is never changed. A command without a reference picks one only when the person has no other job; one that was already started still counts as an open job, so `DONE` asks which job is meant.

**Never closed from WhatsApp**

- Stock alerts (tickets in the Inventory category). Record the quantity in the OS.
- Any ticket in the Safety category (including emergencies reported from the booking page), even after it is resolved in the incident list.
- Any ticket with a safety incident that is not resolved.

A number that is not an active team member can close nothing. Staff words are never sent to a guest.

## Safety incidents

An incident stays open until a signed-in admin presses **Resolve** on the Feedback page, after acknowledging it and writing a note. Closing or resolving the ticket, on the board or anywhere else, does not resolve it. No WhatsApp message resolves it. `ACK <ref>` only acknowledges.

## Guest messages (WhatsApp and the booking page chat)

Every message is checked before any AI reply.

| Result of the check | Reply | AI chat reply | Staff |
|---|---|---|---|
| Urgent | Fixed, with 112 | None | Alerted |
| Unclear | Fixed, with 112 | None | Needs review |
| No concern | Ordinary handling | Yes | As before |

Emergency guidance is added only to the first two rows.

## Word rules and the AI

The word rules run first. The AI may raise a message from "no concern" to unclear or urgent, or from unclear to urgent. It can never lower what the rules said. If it is off, slow (over 4 seconds), or returns something unreadable, the rules' answer stands.

A message with no word of three letters (a code, a number, an emoji) is not sent to the AI. Hindi is sent if it has three or more characters.

## Booking page chat

- Urgent: handled like the "Report an emergency" button. A Critical safety ticket is raised and the team is told. A visitor without a verified number is marked unverified.
- Unclear: saved to Needs review, at most five per booking per hour. Without a verified number, no phone number is attached.

## Limits

- The word rules miss many real emergencies worded in ways they do not know. A missed guest message gets an ordinary AI reply.
- Alerts depend on detection. Closing jobs does not.
- An urgent booking page message raises a ticket, not a safety incident. It has no `ACK` and no 10 minute re-alerts. The same is already true of the emergency button.

## After DONE: "Is it fixed?"

When a guest's own request is resolved (WhatsApp or the board), the guest is asked "Is it fixed? Reply YES or NO."

| Case | Result |
|---|---|
| The guest wrote to us in the last 23.5 hours | The question is sent as text |
| They did not, or the text fails | The `ticket_resolved` template, as before. Nothing is asked |
| Plain YES (or haan, हाँ) as the reply to the question | Ticket Closed, recorded as confirmed by the guest |
| Plain NO (or nahi, नहीं) | Ticket Reopened, and the assignee is told |
| Anything else, or we have sent another message since | Normal chat. The ticket is not changed |

Complaint tickets are never asked about. A photo sent with `DONE` shows on the ticket in Operations (Twilio photos only).
