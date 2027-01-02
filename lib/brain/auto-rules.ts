// Which guest messages may be answered without a person. PURE, fixed rules, checked before the model sees anything.
// When in doubt the message is left for the team: a slow answer is better than a wrong one.

import { OTHER, topicOf } from "./topics"

/** FIXED sends only the two fixed replies (fixed-replies.ts) and writes down the rest, as WATCH does. */
export type Mode = "OFF" | "WATCH" | "FIXED" | "ON"
export const MODES: Mode[] = ["OFF", "WATCH", "FIXED", "ON"]
export type Left =
  | "no_unit" | "not_question" | "money_or_booking" | "access" | "timing" | "problem" | "wants_person" | "attachment" | "request" | "unclear"
  | "past_stay" | "team_talking" | "enough_today" | "not_known" | "safety" | "failed" | "contact" | "answered_already" | "send_failed"

/** Shown to the team, so every message left has a reason they can act on. */
export const LEFT_TEXT: Record<Left, string> = {
  no_unit: "No unit linked to this chat", not_question: "Not a question", money_or_booking: "About money, dates or the booking",
  access: "About keys, codes or getting in", timing: "Early check-in or late check-out", problem: "Sounds like a problem",
  wants_person: "Asked for a person or a phone number", attachment: "Sent a photo or file", request: "Asked your team to do something", unclear: "Not clear what is being asked", past_stay: "The stay is over or cancelled",
  team_talking: "Your team was already in the chat", enough_today: "Already had 5 automatic replies today", not_known: "The brain doesn't know",
  safety: "May be a safety matter", failed: "The AI didn't answer", contact: "The reply held a link or number", answered_already: "Your team answered first", send_failed: "Hostex didn't accept the reply",
}

export const DAILY_LIMIT = 5
/** Friendly lines stop earlier, so there is always room for a real answer. */
export const CHAT_LIMIT = 3
/** Time for the guest to finish typing and for the team to answer first. */
export const WAIT_MS = 45_000
/** A host message this recent means a person is probably in the chat. */
export const TEAM_QUIET_MS = 10 * 60_000
/** Short, and honest that it is not a person. */
export const SIGN_OFF = "\n\n~ Ritumbhara AI assistant"
const OLD_SIGN_OFFS = ["(Auto reply. Our team is here too if you need them.)", "(Automated reply. Ask for our team any time.)"]
/** The lines used before still count, so an older reply in a chat is not taken for the team's. */
export const isOurs = (body: string) => [SIGN_OFF.trim(), ...OLD_SIGN_OFFS].some((line) => body.trimEnd().endsWith(line))

const RULES: [Left, RegExp][] = [
  ["attachment", /\(attachment\b/i],
  ["wants_person", /\b(human|real person|someone|manager|owner|agent|staff|receptionist|call (me|you|us)|phone|contact|whats ?app|mobile|(phone|your|ur|contact) (no|number|num)\b|(taker|taker'?s|guard'?s?) (no|number)|speak|talk)\b/i],
  ["problem", /\b(not (working|clean|cleaned|received|there|coming)|isn'?t|doesn'?t|didn'?t|won'?t|can'?t|cannot|unable|dirty|broken|leak\w*|smell\w*|noise|noisy|insect\w*|cockroach\w*|problem|issue|complain\w*|worst|bad|disappoint\w*|waiting|any update|no one|nobody|stuck|lost|forgot\w*|left (my|our|a)|where is (my|our)|get it back|collect|urgent\w*|resolve\w*|there (is|was|are|were) no|no (hot |garam )?(water|power|light|electricity|geyser|wi-?fi|response|reply)|wasn'?t|haven'?t|hasn'?t|kharab|ganda|gandi|nahi|nahin|nhi|dikkat)\b/i],
  ["request", /\b(arrange|send|resend|share (more|some)|photos?|pics?|pictures?|images?|videos?|remind|inform|tell (the|your|them)|confirm|reply|respond|help|please (get|give|bring|clean|change|do)|(can|could|will|would) (you|u|someone) (please |pls |plz |kindly )?(get|give|bring|clean|change|come|do|make|keep|put|check|refill|replace))\b/i],
  ["money_or_booking", /\b(pay\w*|paid|price\w*|cost\w*|rate|rates|charge\w*|fee|fees|discount\w*|reduc\w*|percent|how much|complimentary|free of (cost|charge)|offer|deal|cheap\w*|refund\w*|cancel\w*|money|rs|rupee\w*|inr|bill|invoice|gst|deposit|upi|cash|book|booking|booked|reserv\w*|available|availability|vacan\w*|extend\w*|extra (night|day|guest|person|people)|one more (night|day)|shift\w*|change (the |my )?(date\w*|room|studio|unit)|dates?|modify|reschedul\w*|upgrade|another (room|studio|unit|property)|kitna|kitne|paisa|paise)\b|₹/i],
  ["timing", /\b(\d{1,2}([:.]\d{2})? ?(am|pm|baje|o.?clock)|\d{1,2}:\d{2}|earl\w*|late\w*|check(ing)? ?out|chek ?out|luggage|bags?|before \d+|after \d+|(is|at|by|around|till|until) \d{1,2})\b/i],
  ["access", /\b(code|codes|password|passcode|pin|otp|key|keys|lock|locked|unlock|enter|entry|get in|access|guard|reception|check(ing)? ?in|chek ?in|reach\w*|arriv\w*|coming|address|location|map|maps|directions?|chabi|chaabi)\b/i],
  // A room number: which unit they mean may not be the one linked to this chat.
  ["unclear", /\b\d{3,4}\b/],
]
/** Question words count at the start of any line, also after a greeting: "Hi how far is the station". */
export const ASKS = /\?|^(?:(?:hi+|hello|hey|sir|ma'?am)[\s,.!]+){0,3}(is|are|do|does|did|can|could|will|would|may|what|where|when|which|who|how|any|kya|kahan|kaha|kab|kaise|kitni)\b|\b(how far|which floor|kya|hai kya|milega|milegi|milta|please (tell|share|let me know)|want to know|tell me)\b|\b(allowed|available)( or not| for (today|tomorrow|tonight).*| today| tomorrow| here| there| now)?\W*$|\bor not\W*$|\bdistance from\b|\bare we allowed\b|\bwondering if\b|\bthere right\b|\bright\W*$/im

/** "Is parking available?" asks about the parking, not about free nights. */
const FACILITY = ["Hot water", "Wi-Fi", "Power backup", "Air conditioning", "Parking", "Pool", "Kitchen and cooking", "Food and delivery", "Washing machine and laundry", "Cleaning and towels", "Gym and shared areas", "TV"]

/** Questions about the place itself that no topic covers. */
const PLACE = /\b(floor|bhk|bed ?rooms?|private|shared|whole (flat|place|apartment)|entire|house rules|any rules|lift|balcony)\b/i

/** Null when the model may try: a question that names something about the place, and nothing that needs a person. */
export function leftFor(text: string): Left | null {
  const t = text.trim()
  const topic = topicOf(t)
  const about = (FACILITY.includes(topic) ? t.replace(/\bavailable\b/gi, " ") : t).replace(/\bhow much (?=distance\b)/gi, "")
  for (const [why, rule] of RULES) {
    if (!rule.test(about)) continue
    if (why === "access" && /\b(how far|distance|kitni door|kitna door)\b/i.test(t) && !/\b(code|password|key|keys|lock|guard|enter|entry|location|address)\b/i.test(t)) continue
    return why
  }
  if (!ASKS.test(t)) return "not_question"
  return topic === OTHER && !PLACE.test(t) ? "unclear" : null
}

/** Links, emails and long numbers never go out by themselves, even when a fact holds one. */
export const holdsContact = (reply: string) => /https?:\/\/|www\.|\S+@\S+\.\S+|\+?\d[\d\s-]{6,}\d/i.test(reply)
