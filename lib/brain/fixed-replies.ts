// The replies that go out in fixed words: early check-in, late check-out, Wi-Fi and entry details, the property manager's number, and "what would you like to know?"
// to a guest who only said hello. PURE, no model.
// Early check-in and late check-out: to anyone who asks. Wi-Fi, codes, address and the number: only to a guest with a confirmed booking.

import { EARLY_CHECKIN_FROM, LATE_CHECKOUT_UNTIL } from "@/lib/inbox/policies"
import { assessByRules, problemSigns } from "@/lib/safety/detect"
import { ASKS, holdsContact, leftFor } from "./auto-rules"

export type Lang = "en" | "hinglish" | "hi"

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
export const LATE: Record<Lang, string> = {
  en: `Check-out is at 10 AM, but no rush, any time before ${LATE_CHECKOUT_UNTIL} is fine.`,
  hinglish: `Check-out 10 AM ka hai, par aaram se, ${LATE_CHECKOUT_UNTIL} se pehle kabhi bhi kar sakte hain.`,
  hi: `चेक-आउट सुबह 10 बजे का है, पर आराम से, ${LATE_CHECKOUT_UNTIL.replace(/ AM$/, "")} बजे से पहले कभी भी कर सकते हैं।`,
}
export const SORRY: Record<Lang, string> = { en: "So sorry about this! ", hinglish: "Iske liye bahut sorry! ", hi: "इसके लिए माफ़ी चाहते हैं। " }
const URGENT: Record<Lang, (phone: string) => string> = {
  en: (p) => `Please call our property manager on ${p} right away. If anyone is in danger, call 112 first.`,
  hinglish: (p) => `Please abhi hamare property manager ko ${p} par call kijiye. Agar koi khatre mein hai toh pehle 112 par call kijiye.`,
  hi: (p) => `कृपया अभी हमारे प्रॉपर्टी मैनेजर को ${p} पर कॉल करें। अगर कोई खतरे में है तो पहले 112 पर कॉल करें।`,
}
export const MANAGER: Record<Lang, (phone: string) => string> = {
  en: (p) => `For this, just give our property manager a call on ${p}. They'll help you out.`,
  hinglish: (p) => `Iske liye hamare property manager ko ${p} par call kar lijiye, woh help kar denge.`,
  hi: (p) => `इसके लिए हमारे प्रॉपर्टी मैनेजर को ${p} पर कॉल कर लीजिए, वे मदद कर देंगे।`,
}
export const REST: Record<Lang, (phone: string) => string> = {
  en: (p) => `For the rest, just give our property manager a call on ${p}.`,
  hinglish: (p) => `Baaki ke liye hamare property manager ko ${p} par call kar lijiye.`,
  hi: (p) => `बाकी के लिए हमारे प्रॉपर्टी मैनेजर को ${p} पर कॉल कर लीजिए।`,
}

// ---------------------------------------------------------------- early check-in

const IN = "(?:check|chek|chck|chk|cheak|chrck)[ -]?i?n(?:g)?(?: in)?\\b"
const CHECK_IN = new RegExp(`\\b${IN}|चेक.?इन`, "i")
const EARLY_WORD = new RegExp(`\\b(early|earlier|jaldi)\\b.{0,25}\\b(${IN}|arriv\\w*|entry|possible|available)|\\b(${IN}|arriv\\w*|entry|come|possible|possible to)\\b.{0,40}\\b(early|earlier|jaldi)\\b|\\bearly check\\b(?!.{0,3}out)|\\bbefore (1|1:00|one) ?pm\\b|\\bearliest\\b.{0,30}\\b${IN}|\\b${IN}.{0,20}\\bearliest\\b|जल्दी`, "i")
/** A morning time up to 11:59, or noon: everything earlier than the normal 1 PM. A bare 11 or 12 counts unless it is at night. */
export const MORNING = /\b(0?[1-9]|1[01])([:.]\d{2})? ?(-|to|or|se)? ?((0?[1-9]|1[01])([:.]\d{2})? ?)?(a\.?m\b|baje\b|in (the )?morning)|\bsubah\b|\b12([:.]\d{2})? ?(pm|noon|baje)\b|\bnoon\b|\bmorning\b|\b(at|by|around|after|before|from|till) 1[12]([:.]\d{2})?\b(?! ?(-|to)? ?\d* ?(p\.?m|(at |in the )?night|raat))/i
const WANTS = /\?|\b(can|could|may|possible|need|want|please|pls|plz|request|provide|give|get|allow\w*|available|chahiye|chaiye|milega|milegi|hoga|jayega|jaega|sakta|sakte|skta|skte)\b|सकत|मिल|चाहिए/i
const NOT_ARRIVAL = /\b(check|chek)[ -]?ing? ?out.{0,20}\bearly\b|\bearly (check|chek)[ -]?ing? ?out\b|\bleav(e|ing) early\b/i

/** Midnight to 4 AM, or "late check-in": someone arriving late. The morning line would be a wrong answer. */
export const LATE_ARRIVAL = /\b(12|0?[1-4])([:.]\d{2})? ?a\.?m\b|\bmid ?night\b|\blate (night )?(check|chek)[ -]?in|\b(check|chek)[ -]?in\b.{0,15}\blate\b/i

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

// ---------------------------------------------------------------- late check-out

const OUT = /\b(check|chek)(ing)?[ -]?out\b|चेक.?आउट/gi
const LEFT_ALREADY = /\b(checked[ -]?out|have check(ed)?[ -]?out|(am|are|m|just|now) (now )?check(ing|in)? ?out|check[ -]?out (done|already|thanks|last night|kr))\b|^\W*we che?c?k ?out\b|^\W*che[ck]+ ?out\W*$/i
const SELF = /\bself check/i
/** Asks when to leave, or to leave later. Not "we have checked out", a date, or the same-day stay of someone who has not booked. */
const LEAVE_TIME = /\b(late|later|little more|flexible|time|timings?|when|kab|extend|possible|allow|till|until|by|at|around|before)\b|\b\d{1,2}([:.]\d{2})? ?(am|pm|baje|noon)\b/i
export function asksLate(text: string): boolean {
  const t = text.replace(/’/g, "'")
  const out = t.match(OUT)
  if (!out || isTrouble(t) || /\b(not|no|don'?t) (be )?need|\b(was|were|kept)\b|\bno (apartment|room)\b/i.test(t) || LEFT_ALREADY.test(t) || SELF.test(t) || (LATE_ARRIVAL.test(t) && !/\blate check[ -]?out/i.test(t)) || /\blate check[ -]?in\b|\bcheck[ -]?in late\b/i.test(t)) return false
  if (/\bearly (check|chek)(ing)?[ -]?out\b|\b(check|chek)(ing)?[ -]?out.{0,20}\bearly\b/i.test(t) || /\b(pm|evening|shaam|same day|\d+(st|nd|rd|th))\b.{0,40}\b(check|chek)[ -]?out|\b(check|chek)[ -]?out.{0,40}\b(same day|\d+(st|nd|rd|th))\b/i.test(t)) return false
  return (WANTS.test(t) || ASKS.test(t)) && LEAVE_TIME.test(t.replace(OUT, " "))
}

// ---------------------------------------------------------------- the manager's number

/** "+919876543210" is shown as "+91 98765 43210". */
export const showPhone = (phone: string) => phone.replace(/^\+91(\d{5})(\d{5})$/, "+91 $1 $2")
const digits = (s: string) => s.replace(/\D/g, "")

const WANTS_PERSON = /\b(contact|phone|mobile|whats ?app) ?(no|number|num|details)\b|\b(your|ur|manager'?s?|owner'?s?|host'?s?|care ?taker'?s?) (no|number|num)\b|\bcall me\b|\b(please|pls|plz|can|could|someone).{0,15}\bcall\b|\b(talk|speak) (to|with)\b|\b(please|pls|plz|need( some| your)?) (help|assistance)\b/i
/** "Plz share the tower no", "check in code please": a question without a question mark. Not "I have shared the code". */
const WANTS_INFO = /\b(kse|kese)\b|\bshare kr (do|dijiye)\b|(^|\n|\b(please|pls|plz|kindly|can you|can u|could you|and|but|property)\b[ ,.]{0,3})(share|send|give|tell|provide)\b.{0,50}\b(code|password|address|location|details|credentials|number|no|procedure|map)\b|\b(code|password|address|location|details|credentials|keys?)\b.{0,12}\b(please|pls|plz)\b|\b(what'?s|let me know (what|where|when|how|if)|how should|kha|kaha|kahan|kidhar|kidhr|kab|kaise|kitne|kitni)\b/i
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
  /** The word rules for danger matched as urgent. A person answers, always. */
  danger: boolean
  /** The manager's number for this property, or null when none is saved. */
  phone: string | null
  /** Our own automatic replies in this chat in the last day. */
  said: string[]
  /** Where the booked unit is, or null when the OS has no map link for it. */
  place?: { name: string; address: string; map: string } | null
  /** The booked unit's own access details. Null unless the booking is confirmed and check-out has not passed. */
  room?: Room | null
  /** Approved facts for guests, closest first: this unit, its property, all units. */
  facts?: { text: string }[]
  /** How many guests the unit is for. */
  sleeps?: number | null
  /** The unit's check-out note, to say what to do with the keys. */
  keysOut?: string | null
}
export interface Room { name: string; /** Ready to send. Null when something is not saved. */ wifi: string | null; entry: string | null }

/** Early check-in, late check-out or both, with the access details or the number when a booked guest also asked something else. Null: not this case. */
export function timesReply(s: Situation): string | null {
  if (s.danger) return null
  const fresh = (lines: Record<Lang, string>) => !s.said.some((m) => Object.values(lines).some((line) => m.includes(line)))
  const early = s.arriving && asksEarly(s.question)
  const late = asksLate(s.question)
  if (!(early || late) || (early && !fresh(EARLY)) || (late && !fresh(LATE))) return null
  const lang = langOf(s.question)
  const times = [early && EARLY[lang], late && LATE[lang]].filter(Boolean).join(" ")
  if (!asksMore(late ? s.question.replace(OUT, " ") : s.question)) return times
  const details = detailsReply(s)
  if (details) return `${times}\n\n${details}`
  const phone = sharePhone(s)
  return phone ? `${times} ${REST[lang](phone)}` : null
}

/** The danger words are generous on purpose. Smoking rules, a kitchen knife or a lost card need the manager, not "call 112". */
const CALM = /\b(don'?t|dont|do not|can (we|i)|allowed to) smoke\b|\bsmoke (cigar|weed|hookah)|\b(provide|give|need|get|have)\b.{0,15}\bknife\b|\b(lost|misplaced)\b.{0,25}\b(card|keys?)\b/i
const SERIOUS = (text: string): boolean => !CALM.test(text) && (assessByRules(text).category !== "OTHER" || /\b(emergency|help|madad|madat|sos)\b|मदद/i.test(text))

const NO_TROUBLE = /\b(no|not an?|without( any)?|any|a) (problems?|issues?)\b|\bnot? bad\b|\bnot available\b|\bperson (is|are) not coming\b|\b(won'?t|wouldn'?t) be an? (problem|issue)\b/gi
const NO_KEYS = /\bkeys?\b.{0,20}\b(not|nahi|nhi|missing)\b|\b(no|not|don'?t|doesn'?t|didn'?t|never|nahi|nhi)\b.{0,20}\bkeys?\b/i
const MORE_TROUBLE = /\b(code|password|pin|wi-?fi)\b[^]{0,15}\bwrong\b|\bchh?ota h|\b(disturb\w*|drill\w*|suspicious)\b|\bthere (was|is|were) no\b|\bonly\b.{0,15}\bneeded\b|\bis crying\b|\bnumber is busy\b|\bnot shown\b|\bno (dispenser|glass|utensils|blankets?)\b|\b(can'?t|cannot|could ?n[o']?t|unable to|not able to) (find|locate|connect|contact|call|reach|be locked|open|lock)\b|\b(don'?t|doesn'?t) work\b|\bnot (reachable|attending|picking)\b|\bi have (some|an?) issues?\b|\bmou?ld\b|\bshouting\b/i
/** Something is wrong, also when it is not put as a question: "Guard doesn't have the keys". */
export const isTrouble = (text: string): boolean => {
  const t = text.replace(/’/g, "'").replace(NO_TROUBLE, " ")
  return !LEFT_ALREADY.test(t) && (NO_KEYS.test(t) || MORE_TROUBLE.test(t) || problemSigns(t))
}

/** "Please change the bedsheet", "I want to extend my stay": no question mark, but somebody has to do something. */
const ASKS_FOR = /\b(please|pls|plz|plss|kindly)\b(?! (find|note|ignore|see|check the (id|attach))).{2,}|\b(i|we) (also )?(want|wanted|need|would like|require)\b|\bneed(ed)? (house ?keeping|cleaning|help)\b|\b(not|isn'?t) (there|available)\b|\bcan (be )?(change|arrange)\b/i
const asksFor = (text: string): boolean => !LEFT_ALREADY.test(text) && ASKS_FOR.test(text)

/** For anything nobody but the team can settle: a question without an answer, a problem, a possible danger. Null: leave it for the team, without a number. */
export function managerReply(s: Situation): string | null {
  const lang = langOf(s.question)
  // Danger comes first, also when the number was given earlier today.
  if (s.danger && SERIOUS(s.question)) return s.booked && s.phone && !s.said.some((m) => m.includes("112")) ? URGENT[lang](showPhone(s.phone)) : null
  const trouble = isTrouble(s.question)
  // "I have lost the access card": not danger, and not a question, but somebody has to act.
  const worry = assessByRules(s.question).level !== "none" && !LEFT_ALREADY.test(s.question)
  const phone = trouble || worry || asksFor(s.question) || wantsAnswer(s.question) ? sharePhone(s) : null
  return phone ? (trouble ? SORRY[lang] : "") + MANAGER[lang](phone) : null
}

/** Booking sites allow a phone number only once a booking is confirmed. Never twice in a day. */
export function sharePhone(s: Situation): string | null {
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

// ---------------------------------------------------------------- Wi-Fi and how to get in, for a booked guest

const WIFI = /\b(wi-?\s?fi|internet)\b|वाई.?फाई/i
const SECRET = /\b(pass ?words?|pass|pwd|details?|credentials?|network|name|id|codes?|share|send|connect)\b|पासवर्ड/i
const BARE = /^\W*((pls|plz|please|share|send|the|me|check.?in|access|entry|gate|door|lock|smart|flat|room)\W+)*(pass ?word|pass|pass ?code|codes?|keys?|entry details|access)(\W+(pls|plz|please|kya hai|bata do))*\W*$/i
const GET_IN = new RegExp([
  "\\b(access|entry|check[ -]?in|gate|door|lock|smart lock|key ?pad|security|guard|building|main gate)\\b.{0,25}\\b(code|codes|pin|pass ?word|pass ?code|details|instructions|procedure|process)\\b",
  "\\b(code|codes|pin|pass ?word|pass ?code)\\b.{0,20}\\b(gate|door|lock|guard|entry|entrance|building|key|keys|flat|room)\\b",
  "\\b(share|send|give|what'?s?|what is|need|asking for)\\b.{0,15}\\b(the |a |my )?(code|codes|lock)\\b",
  "\\bhow\\b.{0,25}\\b(enter|get in|get inside|access|check[ -]?in|(get|collect|take|pick) (the |my )?keys?)\\b",
  "\\b(where|whom|who|kaha|kahan|kha|kidhar|kidhr)\\b.{0,35}\\b(keys?|chabi|chaabi)\\b|\\b(keys?|chabi|chaabi)\\b.{0,20}\\b(where|kaha|kahan|kha|kidhar|kidhr|kaise|milegi|from guard|with guard)\\b",
  "चाबी|कोड",
].join("|"), "i")
const GIVING = /\b(gave|given|giving|handed|handing|leave|left|leaving|return\w*|submit\w*|shared|drop\w*)\b.{0,30}\b(keys?|code|chabi|lock)\b|\b(keys?|code|chabi)\b.{0,20}\b(given|handed|handover|left|returned|de di|dedi|with the guard|with me|inside)\b/i

/** Which details this asks for. A thing that fails ("password is incorrect") is a problem, and a person's to solve. */
export function asksAccess(text: string): { wifi: boolean; entry: boolean } {
  const t = text.replace(/’/g, "'")
  if (isTrouble(t) || GIVING.test(t) || /\b(incorrect|wrong|invalid|different|expired)\b/i.test(t)) return { wifi: false, entry: false }
  const bare = BARE.test(t)
  const wifi = WIFI.test(t) && SECRET.test(t.replace(WIFI, " ")) && (wantsAnswer(t) || t.trim().split(/\s+/).length <= 4)
  const rest = wifi ? t.replace(/\b(wi-?\s?fi|internet)\b.{0,20}\b(pass ?word|pass|code|details)\b|\b(pass ?word|pass|code|details)\b.{0,20}\b(wi-?\s?fi|internet)\b/gi, " ") : t
  const asks = /\b(do i|do we|i have to|from where)\b.{0,30}\b(keys?|chabi)\b|\b(keys?|chabi)\b.{0,20}\b(from|with) (the )?gu?a?r?u?a?rd\b/i.test(t) || /^\W*(check[ -]?in|entry|access) (details|code|process|instructions)\W*$/i.test(t)
  return { wifi: wifi || /^\W*((pls|plz|please|share|send|the|me)\W+)*(pass ?word|pass)\W*$/i.test(t), entry: bare || asks || (GET_IN.test(rest) && (wantsAnswer(rest) || /\bcode\b/i.test(rest))) }
}

/** They name another room: the booking linked here may be the wrong one, and its codes open somebody else's door. */
export const otherRoom = (text: string, unit: string): boolean => {
  const own = new Set(unit.match(/\d+/g) ?? [])
  return (text.match(/\b(room|flat|studio|unit|apartment|apt|villa|penthouse)\D{0,6}(\d{2,4})\b/gi) ?? []).some((m) => !own.has(m.match(/\d+/)![0]))
}

export const addressLine = (lang: Lang, p: NonNullable<Situation["place"]>) => `${ADDRESS[lang]} ${p.name}, ${p.address}\nMap: ${p.map}`
export const entryLine = (lang: Lang, entry: string) => `${ENTRY_LINE[lang]}\n${entry}`
const WIFI_LINE: Record<Lang, string> = { en: "Here's the Wi-Fi:", hinglish: "Wi-Fi yeh raha:", hi: "वाई-फ़ाई यह है:" }
const ENTRY_LINE: Record<Lang, string> = { en: "Here's how to get in:", hinglish: "Andar aane ke liye:", hi: "अंदर आने के लिए:" }

/** The values come from the unit's record and never pass through a model. One thing missing, and a person answers. */
export function detailsReply(s: Situation): string | null {
  if (s.danger || !s.booked || !s.room) return null
  const { wifi, entry } = asksAccess(s.question)
  if (!(wifi || entry) || otherRoom(s.question, s.room.name) || (wifi && !s.room.wifi) || (entry && !s.room.entry)) return null
  const lang = langOf(s.question)
  const address = PLACE.test(s.question) && s.place ? `${ADDRESS[lang]} ${s.place.name}, ${s.place.address}\nMap: ${s.place.map}` : null
  const parts = [address, entry && `${ENTRY_LINE[lang]}\n${s.room.entry}`, wifi && `${WIFI_LINE[lang]}\n${s.room.wifi}`].filter(Boolean) as string[]
  return s.said.some((m) => parts.every((p) => m.includes(p.split("\n").slice(1).join("\n")))) ? null : parts.join("\n\n")
}

/** For our own log: that the details went out, never what they are. */
export const hideDetails = (reply: string, room: Room | null | undefined): string =>
  [[room?.entry, "[entry details]"], [room?.wifi, "[Wi-Fi details]"]].reduce((t, [v, label]) => (v ? t.replace(v, label!) : t), reply)

/** From the unit's record. The guide already holds the codes for most units; a saved code it lacks is added. */
export function roomDetails(u: { name: string; wifiNetwork: string | null; wifiPassword: string | null; gateAccessCode: string | null; doorLockCode: string | null; checkInGuide: string | null; property: { wifiNetwork: string | null; wifiPassword: string | null } }): Room {
  // The pair comes from one place: the unit's network with the property's password would be a wrong answer.
  const net = u.wifiNetwork && u.wifiPassword ? u : u.property
  const guide = (u.checkInGuide ?? "").trim().replace(/\s+(?=\d{1,2}\. [A-Z])/g, "\n")
  const lacks = (code: string | null) => !!code?.trim() && !digits(guide).includes(digits(code))
  const entry = [guide, lacks(u.gateAccessCode) && `Main gate code: ${u.gateAccessCode}`, lacks(u.doorLockCode) && `Door code: ${u.doorLockCode}`].filter(Boolean).join("\n")
  return { name: u.name, wifi: net.wifiNetwork && net.wifiPassword ? `Network: ${net.wifiNetwork}\nPassword: ${net.wifiPassword}` : null, entry: entry || null }
}

// ---------------------------------------------------------------- "we have checked out"

const BYE: Record<Lang, string> = { en: "Thanks for staying with us! Hope you had a good time. Have a safe trip back 🙂", hinglish: "Thank you, hamare saath rukne ke liye! Umeed hai stay accha raha. Safe journey 🙂", hi: "हमारे साथ रुकने के लिए धन्यवाद! उम्मीद है आपका स्टे अच्छा रहा। आपकी यात्रा शुभ हो!" }
const KEYS_BACK = /\b(gave|given|giving|handed|handing|left)\b.{0,30}\bkeys?\b|\bkeys?\b.{0,30}\b(given|handed|with the guard|with guard|at the guard)\b/i
/** Once a day, to a guest who says they have left and asks for nothing. A problem, or a question in the same message, is for a person. */
export function byeReply(s: Situation): string | null {
  const q = s.question.replace(/’/g, "'")
  if (s.danger || !s.booked || !(LEFT_ALREADY.test(q) || KEYS_BACK.test(q)) || SELF.test(q) || ASKS.test(q) || wantsAnswer(q) || NO_KEYS.test(q) || problemSigns(q) || assessByRules(q).level !== "none") return null
  return s.said.some((m) => Object.values(BYE).some((l) => m.includes(l))) ? null : BYE[langOf(q)]
}

// ---------------------------------------------------------------- "our team will reply"

const HOLD: Record<Lang, string> = { en: "Thanks for asking! Our team will get back to you here soon.", hinglish: "Ji, hamari team aapko yahin jaldi reply karegi.", hi: "जी, हमारी टीम आपको यहीं जल्दी जवाब देगी।" }
/** For someone who has not booked, when a person has to answer. Says nothing about the answer. Once a day. */
export function holdReply(s: Situation): string | null {
  if (s.danger || s.booked || !wantsAnswer(s.question) || s.said.some((m) => Object.values(HOLD).some((l) => m.includes(l)))) return null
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
export const isOpenerReply = (body: string): boolean => [OPEN_HELLO, OPEN_QUERY].some((o) => Object.values(o).some((line) => body.includes(line)))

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
