// The two replies that go out in fixed words: early check-in, and the property manager's number. PURE, no model.
// Early check-in: to anyone who asks. The number: only to a guest with a booking, when the brain has no answer.

import { EARLY_CHECKIN_FROM } from "@/lib/inbox/policies"
import { ASKS, holdsContact } from "./auto-rules"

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

// ---------------------------------------------------------------- Hostex's own assistant

/**
 * HostGPT, Hostex's assistant, answers within about 20 seconds. When it has no answer it says it passed the question on.
 * That line is not an answer, so it must not stop ours.
 */
export const HOSTGPT = "HostGPT"
export const isHandOff = (m: { direction: string; body: string; senderName?: string | null }): boolean =>
  m.direction === "OUTBOUND" && m.senderName === HOSTGPT && m.body.length < 130 && !/\d/.test(m.body) && !holdsContact(m.body) && /\b(passed (this|it) to my team|check with my team|(apni|hamari) team ko)\b/i.test(m.body)
