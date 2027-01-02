// The replies that go out in fixed words: early check-in, the property manager's number, and "what would you like to know?"
// to a guest who only said hello. PURE, no model.
// Early check-in: to anyone who asks. The number: only to a guest with a booking, when the brain has no answer.

import { EARLY_CHECKIN_FROM } from "@/lib/inbox/policies"
import { ASKS, holdsContact, leftFor } from "./auto-rules"

type Lang = "en" | "hinglish" | "hi"

const HINGLISH = /\b(kya|hai|hain|ho|hoga|hogi|jayega|jaega|jayegi|sakta|sakte|skta|skte|chahiye|chaiye|mil(ega|egi|ta)|ka|ki|ke|ko|me|mein|se|par|pe|hum|hume|hme|mujhe|muje|muja|aap|aapka|nahi|nhi|kab|kahan|kaha|kaise|kitna|kitne|baje|subah|jaldi|abhi|kal|aaj|karna|krna|karo|batao|bataiye|bhai|ji)\b/gi
/** Two everyday Hindi words, or one in a very short message: "no" and "me" alone are English too. */
export function langOf(text: string): Lang {
  if (/[\u0900-\u097F]/.test(text)) return "hi"
  const hits = new Set((text.match(HINGLISH) ?? []).map((w) => w.toLowerCase()).filter((w) => w !== "me" && w !== "ho" && w !== "se" && w !== "par"))
  return hits.size >= 2 || (hits.size === 1 && text.trim().split(/\s+/).length <= 6) ? "hinglish" : "en"
}

export const EARLY: Record<Lang, string> = {
  en: `You can check in any time after ${EARLY_CHECKIN_FROM}.`,
  hinglish: `Aap ${EARLY_CHECKIN_FROM} ke baad kabhi bhi check-in kar sakte hain.`,
  hi: `आप सुबह ${EARLY_CHECKIN_FROM.replace(/ AM$/, "")} बजे के बाद कभी भी चेक-इन कर सकते हैं।`,
}
const MANAGER: Record<Lang, (phone: string) => string> = {
  en: (p) => `Please call our property manager on ${p}, they will help you with this.`,
  hinglish: (p) => `Iske liye aap hamare property manager ko ${p} par call kar lijiye, woh aapki help kar denge.`,
  hi: (p) => `इसके लिए कृपया हमारे प्रॉपर्टी मैनेजर को ${p} पर कॉल करें, वे आपकी मदद करेंगे।`,
}
const REST: Record<Lang, (phone: string) => string> = {
  en: (p) => `For anything else, please call our property manager on ${p}.`,
  hinglish: (p) => `Baaki kisi bhi cheez ke liye hamare property manager ko ${p} par call kar lijiye.`,
  hi: (p) => `बाकी किसी भी बात के लिए कृपया हमारे प्रॉपर्टी मैनेजर को ${p} पर कॉल करें।`,
}

// ---------------------------------------------------------------- early check-in

const IN = "(?:check|chek|chck|chk|cheak|chrck)[ -]?i?n(?:g)?(?: in)?\\b"
const CHECK_IN = new RegExp(`\\b${IN}|चेक.?इन`, "i")
const EARLY_WORD = new RegExp(`\\b(early|earlier|jaldi)\\b.{0,25}\\b(${IN}|arriv\\w*|entry|possible|available)|\\b(${IN}|arriv\\w*|entry|come|possible|possible to)\\b.{0,40}\\b(early|earlier|jaldi)\\b|\\bearly check\\b(?!.{0,3}out)|\\bbefore (1|1:00|one) ?pm\\b|\\bearliest\\b.{0,30}\\b${IN}|\\b${IN}.{0,20}\\bearliest\\b|जल्दी`, "i")
/** A morning time up to 11:59, or noon: everything earlier than the normal 1 PM. A bare 11 or 12 counts unless it is at night. */
const MORNING = /\b(0?[1-9]|1[01])([:.]\d{2})? ?(-|to|or|se)? ?((0?[1-9]|1[01])([:.]\d{2})? ?)?(a\.?m\b|baje\b|in (the )?morning)|\bsubah\b|\b12([:.]\d{2})? ?(pm|noon|baje)\b|\bnoon\b|\bmorning\b|\b(at|by|around|after|before|from|till) 1[12]([:.]\d{2})?\b(?! ?(-|to)? ?\d* ?(p\.?m|(at |in the )?night|raat))/i
const WANTS = /\?|\b(can|could|may|possible|need|want|please|pls|plz|request|provide|give|get|allow\w*|available|chahiye|chaiye|milega|milegi|hoga|jayega|jaega|sakta|sakte|skta|skte)\b|सकत|मिल|चाहिए/i
const NOT_ARRIVAL = /\b(check|chek)[ -]?ing? ?out.{0,20}\bearly\b|\bearly (check|chek)[ -]?ing? ?out\b|\bleav(e|ing) early\b/i

/** Midnight to 4 AM, or "late check-in": someone arriving late. The morning line would be a wrong answer. */
const LATE_ARRIVAL = /\b(12|0?[1-4])([:.]\d{2})? ?a\.?m\b|\bmid ?night\b|\blate (night )?(check|chek)[ -]?in|\b(check|chek)[ -]?in\b.{0,15}\blate\b/i

export function asksEarly(text: string): boolean {
  const t = text.replace(/’/g, "'")
  if (!WANTS.test(t)) return false
  if (LATE_ARRIVAL.test(t) && !/\b(early|earlier|jaldi)\b/i.test(t)) return false
  if (EARLY_WORD.test(t) && !(NOT_ARRIVAL.test(t) && !CHECK_IN.test(t.replace(NOT_ARRIVAL, " ")))) return true
  return CHECK_IN.test(t) && MORNING.test(t)
}

/** Anything besides the time of arrival that the one line would leave unanswered. */
const MORE = /\b(check|chek)[ -]?(ing )?out|\bcheckout|\bout\b|\b(bags?|luggage|park\w*|price\w*|pay\w*|charge\w*|cost\w*|extra|fees?|discount|refund|cancel\w*|total|rate|rent|kitna|kitne|paise|couples?|unmarried|ids?|aadhaa?r|adhar|wi-?fi|kitchen|cook\w*|geyser|pool|food|breakfast|towels?|lift|balcony|location|address|directions?|password|code|keys?|guard|call|phone|number|contact|whats ?app|dirty|clean\w*|working|photos?|pictures?|pics?|attachment|pets?|dogs?|party|music|availability)\b|₹/i
export const asksMore = (text: string): boolean => MORE.test(text.replace(/\(attachment[^)]*\)/gi, " ")) || (text.match(/\?+/g) ?? []).length > 2

// ---------------------------------------------------------------- the manager's number

/** "+919876543210" is shown as "+91 98765 43210". */
export const showPhone = (phone: string) => phone.replace(/^\+91(\d{5})(\d{5})$/, "+91 $1 $2")
const digits = (s: string) => s.replace(/\D/g, "")

const WANTS_PERSON = /\b(contact|phone|mobile|whats ?app) ?(no|number|num|details)\b|\b(your|ur|manager'?s?|owner'?s?|host'?s?|care ?taker'?s?) (no|number|num)\b|\bcall me\b|\b(please|pls|plz|can|could|someone).{0,15}\bcall\b|\b(talk|speak) (to|with)\b|\b(please|pls|plz|need( some| your)?) (help|assistance)\b/i
/** "Plz share the tower no", "check in code please": a question without a question mark. Not "I have shared the code". */
const WANTS_INFO = /(^|\n|\b(please|pls|plz|kindly|can you|can u|could you|and|but|property)\b[ ,.]{0,3})(share|send|give|tell|provide)\b.{0,50}\b(code|password|address|location|details|credentials|number|no|procedure|map)\b|\b(code|password|address|location|details|credentials|keys?)\b.{0,12}\b(please|pls|plz)\b|\b(what'?s|let me know (what|where|when|how|if)|how should|kha|kaha|kahan|kidhar|kidhr|kab|kaise|kitne|kitni)\b/i
/** A question, or a request for somebody to talk to. Thanks, greetings, plain statements and lone photos are not. */
export function wantsAnswer(text: string): boolean {
  const t = text.replace(/\(attachment[^)]*\)/gi, " ").trim()
  return ASKS.test(t) || WANTS_PERSON.test(t) || WANTS_INFO.test(t) || /क्या|कहाँ|कहां|कब|कैसे|कितन|मिलेगा|मिलेगी|भेज दी|बता/.test(t)
}

export interface Situation {
  question: string
  /** A confirmed booking, or a guest who is staying now. */
  booked: boolean
  /** Before or on the day of arrival. Once inside, "early check-in" means something else. */
  arriving: boolean
  /** The word rules for danger matched. A person answers, always. */
  danger: boolean
  /** The manager's number for this property, or null when none is saved. */
  phone: string | null
  /** Our own automatic replies in this chat in the last day. */
  said: string[]
  /** Where the booked unit is, or null when the OS has no map link for it. */
  place?: { name: string; address: string; map: string } | null
}

/** The early check-in line, with the number added for a booked guest who also asked something else. Null: not this case. */
export function earlyReply(s: Situation): string | null {
  if (s.danger || !s.arriving || !asksEarly(s.question)) return null
  const lang = langOf(s.question)
  if (s.said.some((m) => Object.values(EARLY).some((line) => m.includes(line)))) return null
  if (!asksMore(s.question)) return EARLY[lang]
  const phone = sharePhone(s)
  return phone ? `${EARLY[lang]} ${REST[lang](phone)}` : null
}

/** For a question nobody but the team can answer. Null: leave it for the team, without a number. */
export function managerReply(s: Situation): string | null {
  const phone = s.danger || !wantsAnswer(s.question) ? null : sharePhone(s)
  return phone ? MANAGER[langOf(s.question)](phone) : null
}

/** Booking sites allow a phone number only once a booking is confirmed. Never twice in a day. */
function sharePhone(s: Situation): string | null {
  if (!s.booked || !s.phone) return null
  const shown = showPhone(s.phone)
  return s.said.some((m) => digits(m).includes(digits(shown).slice(-10))) ? null : shown
}

// ---------------------------------------------------------------- the address, for a booked guest

const PLACE = /\b(address|location|google map|maps?|directions?|how (to|do (i|we)|can (i|we)) (reach|come|get there)|kaise (pahuch\w*|aana|aaye))\b|पता|लोकेशन/i
const ENTRY = /\b(code|codes|password|passcode|pin|otp|keys?|lock|guard|gate|tower|floor|room|flat (no|number)|distance|far|near|nearby|nearest)\b/i
const ADDRESS: Record<Lang, string> = { en: "Here's the address:", hinglish: "Address yeh raha:", hi: "पता यह है:" }

/** Only the address or the map, and nothing else a person should answer. */
export function asksAddress(text: string): boolean {
  if (/^\W*(exact |current )?(address|location)\W*$/i.test(text)) return true
  if (!PLACE.test(text) || ENTRY.test(text) || !wantsAnswer(text)) return false
  const rest = text.replace(new RegExp(PLACE, "gi"), " ").replace(/\b((share|send|give|tell)( (me|us))?|exact|current|live)\b/gi, " ")
  return [null, "not_question", "unclear", "access"].includes(leftFor(rest))
}
/** From the unit's own record. Only with a confirmed booking: the sites do not allow it before. */
export function addressReply(s: Situation): string | null {
  if (s.danger || !s.booked || !s.place || !asksAddress(s.question) || s.said.some((m) => m.includes(s.place!.map))) return null
  return `${ADDRESS[langOf(s.question)]} ${s.place.name}, ${s.place.address}\nMap: ${s.place.map}`
}

// ---------------------------------------------------------------- "our team will reply"

const HOLD: Record<Lang, string> = { en: "Thanks for asking. Our team will reply to you here soon.", hinglish: "Ji, hamari team aapko yahin jaldi reply karegi.", hi: "जी, हमारी टीम आपको यहीं जल्दी जवाब देगी।" }
/** For someone who has not booked, when a person has to answer. Says nothing about the answer. Once a day. */
export function holdReply(s: Situation): string | null {
  if (s.danger || s.booked || !wantsAnswer(s.question) || s.said.some((m) => Object.values(HOLD).some((l) => m.startsWith(l)))) return null
  return HOLD[langOf(s.question)]
}

// ---------------------------------------------------------------- "Hi", "I had a query"

const OPEN_HELLO: Record<Lang, string> = { en: "Hi! How can we help?", hinglish: "Hi! Bataiye, kya help chahiye?", hi: "नमस्ते! बताइए, हम क्या मदद कर सकते हैं?" }
const OPEN_QUERY: Record<Lang, string> = { en: "Sure, what would you like to know?", hinglish: "Ji bataiye, kya puchna hai?", hi: "जी बताइए, क्या पूछना है?" }

const HELLO = /^(h+i+|h+e+y+|hell?o+|hlo+|hlw|namaste|namaskar|नमस्ते|good (morning|afternoon|evening))\b|^(नमस्ते|नमस्कार)/
const POLITE = /^(h+i+|h+e+y+|hell?o+|hlo+|hlw|namaste|namaskar|नमस्ते|नमस्कार|good|morning|afternoon|evening|there|sir|ma'?am|madam|ji|team|bhai|bro|dear)$/
const THANKS = /^(o+k+|okay+|k|thanks?|thank|thankyou|thanku|thx|ty|you|u|so|much|sure|great|alright|cool|fine|nice|perfect|noted|got|it|done|yes|ya|yeah|haan|theek|thik|hai|very|a|lot)$/
/** The whole line, after any greeting, only says that a question is coming. */
const QUERY = new RegExp(
  "^((i|we|i've|we've|i'd|ive) )?(just |actually |also )?((have|had|got|have got|am having) )?((a|an|one|1|some|few|a few|another) )?(small |quick |more |other )?(query|queries|questions?|doubts?)( here| please| pls| to ask| for you| sir| ma'?am)*$" +
  "|^((i|we) )?(just |actually |also )?(want|wanted|need|needed|have|had|would like) to (ask|know|enquire|inquire)( you)?( (something|one thing|a thing|a question|a query|few things|some things))?$" +
  "|^(can|could|may) (i|we) (please )?ask( you)?( (something|one thing|a question|a query))?$" +
  "|^(mujhe |mujhko |muje )?(ek |kuch |kuchh )(baat |sawal |question |query |cheez )?(hai|tha|thi|(pu|poo)ch?h?(na|ni) (hai|tha|thi|h)|pooch sakt[ae] h(ai|u|oon))$")

const wordsOf = (line: string) => line.toLowerCase().replace(/’/g, "'").match(/[\p{L}\p{M}\p{N}']+/gu) ?? []

/**
 * Null unless everything the guest wrote since our last message is a greeting, a thank you, or "I have a question", and the
 * last line is not just a thank you. One line about anything else (a photo, a name, a real question) and this is not the case.
 */
export function onlyOpens(text: string): "hello" | "query" | null {
  let kind: "hello" | "query" | null = null
  let last = false
  for (const line of text.split("\n").filter((l) => l.trim())) {
    const words = wordsOf(line)
    if (!words.length) { if (/\?/.test(line)) return null; continue }
    const from = words.findIndex((w) => !POLITE.test(w))
    if (from < 0) { last = HELLO.test(words.join(" ")); if (last) kind ??= "hello" }
    // "Okay thanks, hey I had a query" in one line: the thanks are skipped too.
    else {
      const rest = words.slice(words.findIndex((w) => !POLITE.test(w) && !THANKS.test(w)))
      if (QUERY.test(words.slice(from).join(" ")) || (words.some((w) => !THANKS.test(w) && !POLITE.test(w)) && QUERY.test(rest.join(" ")))) { kind = "query"; last = true }
      else if (words.every((w) => THANKS.test(w) || POLITE.test(w))) last = false
      else return null
    }
  }
  return last ? kind : null
}

/** Asks what they need, once a day per chat. Null: not this case. */
export function openerReply(s: Situation): string | null {
  const kind = s.danger ? null : onlyOpens(s.question)
  if (!kind || s.said.some(isOpenerReply)) return null
  const lang = langOf(s.question)
  return (kind === "query" ? OPEN_QUERY : OPEN_HELLO)[lang === "en" && /\b(namaste|namaskar)\b/i.test(s.question) ? "hinglish" : lang]
}
export const isOpenerReply = (body: string): boolean => [OPEN_HELLO, OPEN_QUERY].some((o) => Object.values(o).some((line) => body.startsWith(line)))

// ---------------------------------------------------------------- lines nobody typed

const SITE_LINE = /^(call ritumbhara hospitality|pre-approval (sent|expired|withdrawn)|special offer (sent|expired|withdrawn)|request to book (accepted|declined|expired)|alteration request (sent|accepted|declined|expired))\.?$/i
/**
 * Hostex's scheduled messages (welcome, directions, check-in, check-out) and the booking site's own notices are saved as
 * sent by "Host". Nobody is in the chat, so they must not keep us quiet. Known wordings only: Airbnb's support team also writes
 * long messages as "Host". When a template in Hostex is reworded, add a few of its words here; until then it counts as a person.
 */
const TEMPLATE = /settling in well|safe travels today|tourist spot distance|private (self ?check-?in )?access to the entire|full access to the private studio|hope you enjoyed your stay with us|smooth and hassle-free as possible|to help you plan your arrival|^thanks for booking|is coming up soon! you can check in|here are the check-?in instructions|apartments are located in/im
export const isScheduled = (m: { direction: string; body: string; senderName?: string | null }): boolean => {
  if (m.direction !== "OUTBOUND" || m.senderName !== "Host") return false
  const t = m.body.trim()
  return SITE_LINE.test(t) || (t.length >= 250 && TEMPLATE.test(t))
}

// ---------------------------------------------------------------- Hostex's own assistant

/**
 * HostGPT, Hostex's assistant, answers within about 20 seconds. When it has no answer it says it passed the question on.
 * That line is not an answer, so it must not stop ours.
 */
export const HOSTGPT = "HostGPT"
export const isHandOff = (m: { direction: string; body: string; senderName?: string | null }): boolean =>
  m.direction === "OUTBOUND" && m.senderName === HOSTGPT && m.body.length < 130 && !/\d/.test(m.body) && !holdsContact(m.body) && /\b(passed (this|it) to my team|check with my team|(apni|hamari) team ko)\b/i.test(m.body)
