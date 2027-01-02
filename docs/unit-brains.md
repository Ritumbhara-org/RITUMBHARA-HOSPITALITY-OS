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

## Automatic replies (`lib/brain/auto.ts`)

For Airbnb, Booking.com and Agoda messages that arrive through Hostex. Four settings on the page, in `AutoReplySetting`:
Off (also when nothing is saved), Watch (writes what it would have sent, sends nothing), Set replies (`FIXED`) and On.

1. The Hostex webhook saves the message, then waits 45 seconds. If the guest writes again or the team answers, it stops.
2. Replies in fixed words (`lib/brain/fixed-replies.ts`), no model:
   - What we already know (`lib/brain/known-replies.ts`), before everything below: check-in and check-out times, late arrival, flat number, self check-in, where to leave keys,
     unmarried couples, local guests, IDs, open dates, and questions an approved fact answers (parking, kitchen, pets, distance). Each part of a message is answered in one reply; the
     manager's number (booked) or "our team will reply" (not booked) covers the rest. Facts are sent in their own words, so correct the fact to correct the reply. Facts are in English, so
     Hindi and Hinglish questions about the place still go to step 4. Nothing for a possible danger, and nothing already said that day.
     A guest who asks for towels or bedsheets before arriving is told it will be done: the chat stays unread, so someone must do it.
   - Early check-in, to anyone who asks: any time after 11:45 AM (`EARLY_CHECKIN_FROM`). Late check-out the same way: any time before 10:30 AM (`LATE_CHECKOUT_UNTIL`).
   - Wi-Fi, gate and door codes, and how to get in, when a guest with a confirmed booking asks (`detailsReply`). Read from the
     booked unit, never through the model, and hidden in our log. Not after check-out time, not when the booking is cancelled, not when they name another room.
   - A thank-you to a guest who says they have checked out, once a day. The chat stays unread.
   - The property manager's number, to a guest with a confirmed or current booking whose question would be left for the
     team in step 3 or that the brain does not know. Also for a problem that is not put as a question. Once a day per chat. For a possible danger
     the reply says to call the manager now, and 112 first if anyone is in danger. Never before
     booking: the sites forbid it. Numbers live in `PropertyManagerPhone`, edited on the page. The chat stays unread.
   - "Hi" or "I had a query" and nothing else: asks what they need, once a day per chat. Not after the stay. The chat stays unread.
   - The address and map link, to a guest with a confirmed or current booking who asks only for that. From the unit's record, and only when it has a map link.
   - "Our team will reply to you here soon", once a day, to someone without a booking whose question needs a person. The chat stays unread.
   - Messages that ask nothing (`lib/brain/chat-replies.ts`): thanks, arrival times, ID photos, compliments, "I want to book". Each line once a day per chat,
     and none after 3 automatic replies that day (`CHAT_LIMIT`). Never for a problem, a possible danger or the site's own notices.
3. Fixed rules (`lib/brain/auto-rules.ts`) leave for the team: money, dates and bookings, keys and codes, early or late times,
   problems, requests for a person, photos, and messages that are not questions.
4. The brain answers from approved facts only. Here even the guest's own numbers may not be repeated. Someone who has not
   booked is never told how to get in or the exact address.
5. Before sending it looks once more, then replies through Hostex with a line saying it is automated. At most 5 a day per chat,
   never within 10 minutes of a host message, and never twice for one message (`AutoReply.messageId` is unique).

HostGPT, Hostex's own assistant, often writes first. Its "passed this to my team" line does not count as an answer, so ours
still goes out. A real answer from it, or from the team, stops ours.

Hostex's scheduled messages (welcome, directions, check-in, check-out) and site notices such as "Pre-approval expired" are saved as sent by "Host".
`isScheduled` in `fixed-replies.ts` knows their wording and ignores them, so they do not count as the team being in the chat. Reword a template in Hostex, and add its words there.

Everything left is listed with its reason. Run `prisma/sql/2026-12-31_auto_replies.sql` and
`prisma/sql/2027-01-01_two_automatic_replies.sql` once each.

## Learning and ideas

- "Learn from past replies" reads the last 60 conversations of a unit and suggests facts the team stated
  (`lib/brain/learn.ts`). Names, contacts and codes are removed before anything goes to the model. Always needs approval.
- Ideas (`lib/brain/ideas.ts`) are counts of what guests wrote about, by fixed rules, not AI.

## Setup

Run `prisma/sql/2026-12-31_unit_brains.sql` once. Uses the existing `GROQ_API_KEY`.

## Price and tone

A plain "price?" from someone without a booking gets a fixed line that points to the listing (`lib/inbox/voice.ts`), never an amount. One word about
anything else (discount, food, late, extra) leaves it for the team. `VOICE` in the same file is the writing style for drafts, automatic replies and
the WhatsApp assistant, taken from how the team writes to guests.

## Distances

"How far is ..." is answered from an approved fact. When there is none, `lib/maps/distance.ts` finds the place and the drive on a live map:
Google Maps (Places API New, Routes API) when `GOOGLE_MAPS_API_KEY` is set, else OpenStreetMap, which needs no key. The model only picks out the place names, which must be words the guest wrote; the numbers and the sentence never
come from it. It starts from the property's housekeeping point, or a pin in its map link. No point, a place not found, or a second
question in the message: nothing is looked up, and the question goes on as any other. 
The free services (Nominatim for places, FOSSGIS for driving) are shared and allow at most one request a second, with our name in the request and
OpenStreetMap named in the reply. Only a place name is sent, never the guest's message. Access can be withdrawn; `FREE_MAPS=off` stops using them.
Policy: https://operations.osmfoundation.org/policies/nominatim/

## Learning

Every evening `/api/cron/brain-learn` reads the last two days of Hostex chats and suggests facts from what the team told guests. Replies written by
HostGPT or by the OS are skipped, so the brain never learns from a machine. Suggestions wait on the Unit Brains page, and the bell says how many.
Nothing is used before it is approved; a rejected one does not come back. `worth-learning.ts` drops what is not worth
asking about: check-in and check-out times (the owner's rules), anything about one guest, full addresses, and what is already known in other words.
