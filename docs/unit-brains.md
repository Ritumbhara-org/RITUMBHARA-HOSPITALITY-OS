# Unit brains (`/brains`)

One assistant per unit. All share one small language model (`openai/gpt-oss-20b` on Groq, `lib/brain/model.ts`). What
differs is each unit's own approved facts (`BrainFact`), so a correction works at once and nothing is retrained.

## How an answer is made (`lib/brain/answer.ts`)

1. Safety word rules first. A guest message that may be about danger is never answered by the model.
2. Facts: approved ones for the unit, its property and all units; the unit's own record (address, times, size); for staff
   also what is happening now (current stay, next check-in, open tickets, cleaning).
3. The model must answer in a fixed shape: does it know, which facts it used, the reply.
4. `lib/brain/check.ts` refuses the reply when it names no fact, names one that does not exist, holds a number, link or
   contact that is not in those facts, or looks like it holds a password or code. A refused reply counts as "doesn't know".
5. "Doesn't know" is saved and shown on the page, to be taught.

The number check also lets through numbers from the guest's own message and booking, so a reply is still read by a person
before it goes to an OTA.

## Where it is used

| Place | What happens |
|---|---|
| Unit Brains page | Ask as a guest or as staff. Nothing is sent. |
| Inbox, "AI draft" | Draft from the linked unit's facts, with a note of what it used. Staff send it. |
| WhatsApp assistant | Already replies to guests. Approved facts are added to what it knows; when they don't cover a question it raises a ticket. Staff can ask about a unit of their own property. |
| Booking page chat | Approved facts, only after the guest verified their number. |

With no approved facts, the inbox, WhatsApp and booking page work as before.

Passwords and codes are never facts. They stay on the unit and are sent only by `lib/guests/access.ts`.

## Learning and ideas

- "Learn from past replies" reads the last 60 conversations of a unit and suggests facts the team stated
  (`lib/brain/learn.ts`). Names, contacts and codes are removed before anything goes to the model. Always needs approval.
- Ideas (`lib/brain/ideas.ts`) are counts of what guests wrote about, by fixed rules, not AI.

## Setup

Run `prisma/sql/2026-12-31_unit_brains.sql` once. Uses the existing `GROQ_API_KEY`.
