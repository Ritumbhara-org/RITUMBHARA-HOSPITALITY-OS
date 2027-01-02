// Questions we already know the answer to, so nobody is sent to the manager for a check-in time or a flat number.
// PURE, no model. Fixed words for the house rules; everything about a place is the text of one of its approved facts, so a
// fact corrected on the Unit Brains page is right here at once. One message may ask several things: each part is answered,
// and what we do not know goes to the manager (booked) or the team (not booked), in the same reply.

import { assessByRules } from "@/lib/safety/detect"
import { asksStayPrice } from "@/lib/inbox/voice"
import { asksDistance } from "@/lib/maps/distance-rules"
import { ASKS } from "./auto-rules"
import { EARLY, LATE, LATE_ARRIVAL, REST, MANAGER, SORRY, addressLine, asksAccess, asksEarly, asksLate, entryLine, isTrouble, langOf, otherRoom, sharePhone, wantsAnswer, type Lang, type Situation } from "./fixed-replies"

type Lines = Record<Lang, string>
export const KNOWN = {
  timeIn: { en: "Check-in is from 1 PM, but you can come any time after 11:45 AM.", hinglish: "Check-in 1 PM se hai, par aap 11:45 AM ke baad kabhi bhi aa sakte hain.", hi: "चेक-इन दोपहर 1 बजे से है, पर आप सुबह 11:45 के बाद कभी भी आ सकते हैं।" },
  timeOut: { en: "Check-out is by 10 AM.", hinglish: "Check-out 10 AM tak hai.", hi: "चेक-आउट सुबह 10 बजे तक है।" },
  anytime: { en: "Yes, that's fine. Check-in is any time from 1 PM.", hinglish: "Haan ji, bilkul. 1 PM ke baad kabhi bhi check-in kar sakte hain.", hi: "जी हाँ, बिल्कुल। दोपहर 1 बजे के बाद कभी भी चेक-इन कर सकते हैं।" },
  lateOk: { en: "No problem at all, you can check in late, at any hour.", hinglish: "Koi problem nahi, aap late bhi aa sakte hain, kisi bhi time.", hi: "कोई बात नहीं, आप देर से भी आ सकते हैं, किसी भी समय।" },
  selfIn: { en: "Yes, it's self check-in.", hinglish: "Haan ji, self check-in hai.", hi: "जी हाँ, सेल्फ चेक-इन है।" },
  selfInLater: { en: "It's self check-in. You'll get all the steps and codes here once you book.", hinglish: "Self check-in hai. Book karte hi saare steps aur codes yahin mil jayenge.", hi: "सेल्फ चेक-इन है। बुक करते ही सारे स्टेप्स और कोड यहीं मिल जाएँगे।" },
  keysGuard: { en: "Please hand the keys and access card to the guard.", hinglish: "Keys aur access card guard ko de dijiye.", hi: "चाबी और एक्सेस कार्ड गार्ड को दे दीजिए।" },
  keysNone: { en: "No keys to return, just lock the door when you leave.", hinglish: "Koi key wapas nahi karni, bas jaate waqt door lock kar dijiye.", hi: "कोई चाबी वापस नहीं करनी, बस जाते समय दरवाज़ा लॉक कर दीजिए।" },
  keysCaretaker: { en: "Please hand the keys to the caretaker.", hinglish: "Keys caretaker ko de dijiye.", hi: "चाबी केयरटेकर को दे दीजिए।" },
  exactLater: { en: "You'll get the exact address once you book.", hinglish: "Exact address book karte hi mil jayega.", hi: "पूरा पता बुक करते ही मिल जाएगा।" },
  dates: { en: "The listing shows live dates. If your dates are open there, you can book straight away.", hinglish: "Listing pe live dates dikhti hain. Agar aapki dates open hain toh seedha book kar sakte hain.", hi: "लिस्टिंग पर लाइव तारीखें दिखती हैं। अगर आपकी तारीखें खुली हैं तो सीधे बुक कर सकते हैं।" },
  datesGone: { en: "Sorry, if those dates aren't open on the listing, they're already booked.", hinglish: "Sorry, agar listing pe dates open nahi hain toh woh book ho chuki hain.", hi: "माफ़ कीजिए, अगर लिस्टिंग पर तारीखें खुली नहीं हैं तो वे बुक हो चुकी हैं।" },
  price: { en: "The price is on the listing, just put in your dates and you'll see the total.", hinglish: "Price listing pe hai, apni dates daaliye toh total dikh jayega.", hi: "कीमत लिस्टिंग पर है, अपनी तारीखें डालिए तो टोटल दिख जाएगा।" },
  couples: { en: "Yes, unmarried couples are welcome. We just need a valid ID from each of you.", hinglish: "Haan ji, unmarried couples allowed hain. Bas dono ki valid ID chahiye.", hi: "जी हाँ, अविवाहित कपल्स का स्वागत है। बस दोनों की वैध आईडी चाहिए।" },
  locals: { en: "Yes, local guests are welcome, with a valid ID for each guest.", hinglish: "Haan ji, local guests allowed hain, bas har guest ki valid ID chahiye.", hi: "जी हाँ, लोकल गेस्ट का स्वागत है, बस हर गेस्ट की वैध आईडी चाहिए।" },
  couplesLocals: { en: "Yes, unmarried couples and local guests are welcome. We just need a valid ID from each guest.", hinglish: "Haan ji, unmarried couples aur local guests dono allowed hain. Bas har guest ki valid ID chahiye.", hi: "जी हाँ, अविवाहित कपल्स और लोकल गेस्ट दोनों का स्वागत है। बस हर गेस्ट की वैध आईडी चाहिए।" },
  ids: { en: "Just share a photo of each guest's ID here in the chat, before check-in.", hinglish: "Har guest ki ID ki photo yahin chat mein bhej dijiye, check-in se pehle.", hi: "हर गेस्ट की आईडी की फ़ोटो यहीं चैट में भेज दीजिए, चेक-इन से पहले।" },
  noPhone: { en: "We can't share a number before booking, but ask us anything here and we'll help.", hinglish: "Booking se pehle number share nahi kar sakte, par yahin kuch bhi puch lijiye.", hi: "बुकिंग से पहले नंबर शेयर नहीं कर सकते, पर यहीं कुछ भी पूछ लीजिए।" },
  help: { en: "Sure, tell us, how can we help?", hinglish: "Ji zaroor, bataiye kya help chahiye?", hi: "जी ज़रूर, बताइए क्या मदद चाहिए?" },
  ask: { en: "What would you like to know?", hinglish: "Aur kya jaanna hai?", hi: "और क्या जानना है?" },
  sure: { en: "Sure, we'll take care of that before you come.", hinglish: "Ji zaroor, aapke aane se pehle kar denge.", hi: "जी ज़रूर, आपके आने से पहले कर देंगे।" },
} satisfies Record<string, Lines>
const TEAM: Lines = { en: "For the rest, our team will reply to you here soon.", hinglish: "Baaki ke liye hamari team yahin reply karegi.", hi: "बाकी के लिए हमारी टीम यहीं जवाब देगी।" }

const IN = "check(ed|ing)?[ -]{0,2}in"
const has = (rx: RegExp) => (t: string) => rx.test(t)

// ---------------------------------------------------------------- times

/** Clock times in a message, as hours of the day. Numbers of guests, nights, dates, floors and prices are not times. */
export function hoursIn(text: string): number[] {
  const t = text.replace(/\b(\d{1,2})[:.](\d{2})?[ :.]*(am|pm)\b/gi, "$1 $3").replace(/\b(\d{1,2}) ([0-5]0) ?(am|pm)\b/gi, "$1:$2 $3")
  const rx = /(?<![\d₹.,:/-])(\d{1,2})([:.][0-5]\d)?(?: ?(?:-|to) ?(\d{1,2})([:.][0-5]\d)?)? ?(a\.?m\b|p\.?m\b|baje|noon)?(?![\d:/]|[.,]\d| ?-? ?(guests?|people|persons?|adults?|members|couples?|nights?|days?|hours?|hrs?\b|min\w*|kms?\b|rs\b|k\b|th\b|st\b|nd\b|rd\b|jan\w*|feb\w*|mar\w*|apr\w*|may\b|june?\b|july?\b|aug\w*|sep\w*|oct\w*|nov\w*|dec\w*|bhk|rooms?|beds?|towels?|more|extra|%))/gi
  const out: number[] = []
  for (const m of t.matchAll(rx)) {
    const h = Number(m[1])
    const night = /^.{0,12}\b(night|evening|raat|shaam)\b/i.test(t.slice(m.index + m[0].length)) || /\b(night|evening|raat|shaam)\b.{0,8}$/i.test(t.slice(0, m.index))
    const half = (m[5] ?? "").toLowerCase().replace(/\./g, "")
    if (h > 23 || (!half && !m[2] && !/\b(at|by|around|before|after|is|be|till|until|in|make it|about)\s*$|^\W*$/i.test(t.slice(0, m.index)) && !/^\W*(ish|(won'?t )?(be )?possible|ok)/i.test(t.slice(m.index + m[0].length)))) continue
    if (half === "am") out.push(h === 12 ? 0 : h)
    else if (half === "pm") out.push(h === 12 ? 12 : h < 12 ? h + 12 : h)
    else if (half === "noon") out.push(12)
    else out.push(h >= 13 || h === 0 ? h : night && h < 12 ? h + 12 : h >= 5 ? h : h + 12)
  }
  return out
}
const ABOUT_IN = new RegExp(`\\b(${IN}|reach\\w*|arriv\\w*|com(e|ing)|be there|get (the|our|my) (room|flat)|need the (room|flat)|landed|will be|possible|ok(ay)?|work|make it|do it|request)\\b|^\\W*[\\d:. apm]+\\W*$`, "i")
const WISH = /\?|\b(can|could|may|want|need|request\w*|possible|please|pls|plz|kindly|hope|if|will it|is it|ho jayega|sakte|let me know|lot of wait)\b/i
const OUT = /\bcheck(ing)?[ -]?out\b|\b(extend|stay|keep|have it) till\b|\bleav(e|ing)\b/i
const ASKS_TIME_IN = new RegExp(`\\b(what('?s| is)? .{0,12}(timings?|time)|when|timings?|time|kab)\\b.{0,30}\\b${IN}\\b(?! (late|early))|\\b${IN}\\b.{0,20}\\b(time|timings?|kab)\\b`, "i")

/** One line about arriving, or null. */
function arrival(t: string, s: Situation): keyof typeof KNOWN | "early" | null {
  if (!s.arriving) return null
  const noOut = t.replace(new RegExp(`\\b(late )?check(ing)?[ -]?out\\b( time)?( (is |at |by |around )+\\d{1,2}([:.]\\d\\d)? ?(am|pm)?)?`, "gi"), " ")
  const hours = hoursIn(noOut)
  const asks = WISH.test(t) || ASKS.test(t)
  if (!asks || /\b(luggage|bags?|breakfast|cleaning|cab|taxi|bus leaves|pay\w*|advance|dates?)\b/i.test(t)) return null
  if (/\bbefore (1|1:00|one) ?pm\b/i.test(t) || (asksEarly(t) && hours.some((h) => h >= 4 && h <= 12))) return "early"
  const late = new RegExp(`\\b${IN} (a (bit|little) )?late\\b|\\blate (night )?${IN}\\b|\\bcheck in (a )?late\\b`, "i").test(noOut) || LATE_ARRIVAL.test(noOut)
  const about = ABOUT_IN.test(noOut) || late
  // The villa's own fact asks late guests to call first: a person's to settle.
  const lateLine = s.facts?.some((f) => /after 11 PM, but/i.test(f.text)) ? null : "lateOk" as const
  if (about && !OUT.test(noOut) && hours.some((h) => h >= 20 || h <= 4)) return lateLine
  if (late) return hours.some((h) => h >= 13 && h < 20) ? "anytime" : lateLine
  if (ASKS_TIME_IN.test(t) && !hours.some((h) => h >= 5 && h <= 11)) return "timeIn"
  if (about && !OUT.test(noOut) && hours.some((h) => h >= 5 && h <= 12)) return "early"
  if (about && !OUT.test(noOut) && hours.some((h) => h >= 13)) return "anytime"
  return asksEarly(t) || new RegExp(`\\babhi ${IN}\\b`, "i").test(t) ? "early" : null
}
const ASKS_TIME_OUT = /\b(what|when|whats|timings?|time|kab)\b.{0,40}\bcheck ?-?out\b|\bcheck ?-?out\b.{0,15}\b(time|timings?|kab)\b/i
function leaving(t: string): "late" | "timeOut" | null {
  if (/\b(fees?|nominal)\b/i.test(t)) return null
  if (ASKS_TIME_OUT.test(t) && !/\b(issue|problem|would be)\b/i.test(t) && new RegExp(`\\b${IN}\\b`, "i").test(t) && !/\blate\b|\bcan it\b/i.test(t)) return "timeOut"
  if (asksLate(t)) return "late"
  const hour = hoursIn(t).some((h) => h >= 10 && h <= 23)
  return hour && (/\bcheck ?-?out\b/i.test(t) || /\bextend till\b/i.test(t)) && !/\b(checked|checking) ?out\b|\bsame (day|evening)\b/i.test(t) && WISH.test(t) ? "late" : null
}

// ---------------------------------------------------------------- everything else

const LOCALS = /\blocal (ids?|guests?|people|couples?|residents?)\b|\b(are|we're|allow|for) locals\b|\b(jaipur|alwar) ids?\b/i
const COUPLES = /\b(unmarried|un-married|not married|couples?)\b/i
const ALLOW = /\b(allow\w*|available for|accept\w*|ok(ay)?|issue|problem|restriction|fine|stay)\b/i
const ROOMISH = /\b(available|availability|vacant|free)\b/i
const ABOUT_ROOM = /\b(rooms?|property|place|flat|studio|apartment|bnb|villa|farm ?house|today|tomorrow|tonight|now|dates?|weekend|hai|nights?|jan|feb|mar|apr|dec|nov|it|this)\b/i
const FACILITY = /\b(park\w*|wi-?fi|kitchen|pool|towels?|geyser|lift|tv|food|breakfast|rental|bike|scooter|cook|chef|bon ?fire|iron|heater|blankets?|washing|discount|facilit\w*|charging|scooty|other|another)\b/i

/** Words in the question, and the fact that answers it. The closest fact wins: this unit, then the property, then all. */
const FROM_FACTS: { q: RegExp; fact: RegExp; more?: RegExp }[] = [
  { q: /\bpark(ing)?\b/i, fact: /\bparking\b/i },
  { q: /\b(extra )?blankets?\b/i, fact: /^blankets? (is|are) provided/i },
  { q: /\btowels?|toiletr\w*\b/i, fact: /^towels are provided/i },
  { q: /\b(lift|elevator|life facility)\b/i, fact: /\blift\b/i },
  { q: /\b(gas|cylinder|stove|induction|utensils?|cookware|microwave|fridge)\b|\b(can|to) (i |we )?cook\b/i, fact: /\binduction cooktop\b|\b(full|equipped) kitchen/i },
  { q: /\b(charges?|extra|free|pay)\b.{0,30}\bkitchen\b|\bkitchen\b.{0,30}\b(charges?|extra|free|pay)\b/i, fact: /^using the kitchen/i },
  { q: /\bwashing machine|laundry\b/i, fact: /washing machine/i },
  { q: /\bbreakfast\b/i, fact: /breakfast/i },
  { q: /\b(food|dinner|lunch|meals?|zomato|swiggy)\b/i, fact: /\b(order food|zomato|food can be)\b/i },
  { q: /\bsmok\w+\b/i, fact: /smoking/i },
  { q: /\b(alcohol|wine|beer|liquor|drinks?)\b/i, fact: /\balcohol\b/i },
  { q: /\bhouse ?keeping\b|\b(rooms?|bathrooms?)\b.{0,20}\bclean\w*\b|\bhow often\b.{0,30}\bclean/i, fact: /^housekeeping/i },
  { q: /\bpets?\b|\bdogs?\b|\bcats?\b/i, fact: /^pets are/i },
  { q: /\bkitchen\b.{0,30}\b(part|inside|outside|private)\b/i, fact: /kitchen/i },
  { q: /\b(far|distance)\b.{0,40}\bairport\b|\bairport\b.{0,20}\b(far|distance)\b/i, fact: /\bairport\b.{0,20}\bkm\b|\bkm from [a-z ]*airport|airport is about/i },
  { q: /\b(far|distance)\b.{0,50}\b(station|stations|junction)\b/i, fact: /railway station/i },
]
/** Only the sentences that answer: "There is a lift.", without the gym and the library. */
const sentences = (text: string, rx: RegExp) => { const one = text.split(/(?<=[a-z)]\.)\s+(?=[A-Z])/).filter((x) => rx.test(x)); return one.length ? one.join(" ") : text }
const plain = (text: string) => text.replace(/^\((this unit|this property|all units)\) /, "")

const ANY_STEPS = /\bwhat is the (procedure|process)\b|\bwhat to show\b.{0,20}\bguard\b|\bcheck ?-?in (credentials?|details?|process)\b|\b(take|collect|get) the keys and check ?-?in\b|^\W*password for key\W*$|\basking for (a |the )?code\b|\bcode\b.{0,20}\bnot received\b/im

/** "Can I bring my dog?" is answered yes or sorry first, as people do. */
const yesOrSorry = (t: string, fact: string): string => {
  // "Any extra charge?" and "is there gas?" are not answered by a yes.
  if (/\b(extra|charges?|gas|cylinder)\b/i.test(t) || !/(^|\n|[,.!] )\W*((hi+|hello|hey|sir|mam|and|also|ok(ay)?)\W+)*(is|are|do|does|can|could|will|would|any)\b|\b(allowed|available|right|there)\W*$/i.test(t)) return fact
  return `${/\b(not|no|cannot)\b/i.test(fact) ? "Sorry" : "Yes"}, ${/^[A-Z][a-z]/.test(fact) ? fact[0].toLowerCase() + fact.slice(1) : fact}`
}

interface Part { text: string; /** The words of an approved fact. */ fact?: boolean; /** About a time. */ when?: boolean; /** Which segments it answers. */ hit: (segment: string) => boolean }

function parts(s: Situation, t: string): Part[] {
  const lang = langOf(s.question)
  const say = (k: keyof typeof KNOWN): string => KNOWN[k][lang]
  const fact = (rx: RegExp) => { const f = s.facts?.find((x) => rx.test(plain(x.text))); return f ? sentences(plain(f.text), rx) : null }
  const self = !!fact(/self check-?in/i)
  const out: Part[] = []
  const add = (text: string | null | undefined, hit: (x: string) => boolean, when = false) => { if (text && !out.some((p) => p.text === text)) out.push({ text, hit, when }) }

  // Getting in, for a booked guest: the unit's own steps.
  const wants = asksAccess(s.question)
  const numbers = /\b(flat|room|block|tower|building|apartment|studio)\b.{0,12}\b(no|number|num|name)\b|\bwhich (building|tower|block|flat)\b/i
  const steps = s.booked ? ANY_STEPS : /\bcheck ?-?in (details?|process|procedure)\b/i
  const selfQ = /\bself[ -]?check ?-?in\b/i
  if (s.booked && s.room && !otherRoom(s.question, s.room.name)) {
    const unit = s.place?.name ?? s.room.name
    const entry = wants.entry || steps.test(t) || (numbers.test(t) && /\breached\b|\bcheck ?-?in\b/i.test(t))
    if (numbers.test(t) || /\bis (it|this) (ashadeep|wonder)\b/i.test(t)) add(lang === "en" ? `You're in ${unit}.` : lang === "hinglish" ? `Aap ${unit} mein hain.` : `आपका रूम ${unit} है।`, (x) => numbers.test(x) || /\bis (it|this)\b/i.test(x))
    if (selfQ.test(t) && self) add(say("selfIn"), has(selfQ))
    if (entry && s.room.entry) add(entryLine(lang, s.room.entry), (x) => steps.test(x) || asksAccess(x).entry || numbers.test(x) || selfQ.test(x) || /\b(guard|code|key|password)\b|\breceived\b|\breached\b|\bcheck ?-?in\b/i.test(x))
  } else if (!s.booked && self && (wants.entry || steps.test(t) || selfQ.test(t))) add(say("selfInLater"), (x) => asksAccess(x).entry || steps.test(x) || selfQ.test(x))

  const keysBack = /\bwhere\b.{0,25}\b(leave|drop|give|return|keep|submit)\b.{0,15}\bkeys?\b|\bkeys?\b.{0,10}\b(kaha|kahan|kisko)\b.{0,15}\b(de|dena|rakh)\w*/i
  if (s.booked && keysBack.test(t) && s.keysOut) add(say(/no key/i.test(s.keysOut) ? "keysNone" : /caretaker/i.test(s.keysOut) ? "keysCaretaker" : /guard/i.test(s.keysOut) ? "keysGuard" : "ask"), has(keysBack))

  // Where
  const where = /\b(location|address|landmark|directions?|where (is|are) (this|it|the (property|place|flat|studio|room)|your)|located|kahan|kaha) ?(hai|h)?\b/i
  const asksWhere = where.test(t) && !/^\W*thank|\b(reach|at) (the )?location\b|\bwill be at\b|\bkeys?\b|\bfloor\b|\brouter\b|\bremote\b|\bwhere .{0,15}(park|share|leave)\b/i.test(t) && (wantsAnswer(t) || ASKS.test(t) || t.split(/\s+/).length <= 9)
  if (asksWhere) {
    if (s.booked && s.place) add(addressLine(lang, s.place), (x) => where.test(x) || /\bhow to (reach|get)\b/i.test(x))
    else if (!s.booked) { const area = fact(/^we're (in|on|at|near) /i); if (area && lang !== "hi") add(`${area} ${say("exactLater")}`, has(where)) }
  }

  // When
  const l = s.booked || s.arriving ? leaving(t) : null
  // "Our train leaves at 4, can we check out at 2:30?" says nothing about arriving.
  const came = l && !new RegExp(`\\b${IN}\\b`, "i").test(t) && !/\bearly check\b/i.test(t) ? null : arrival(t, s)
  const a = came === "timeIn" && (wants.entry || steps.test(t)) ? null : came
  if (a) add(a === "early" ? EARLY[lang] : say(a), (x) => arrival(x, s) !== null || (hoursIn(x).length > 0 && !OUT.test(x)) || new RegExp(`\\b${IN}\\b`, "i").test(x) || /\b(our|the|my) room by then\b|\bready\b|^\W*(ho jyga|possible)\W*$/i.test(x), true)
  if (l) add(l === "late" ? LATE[lang] : say("timeOut"), (x) => leaving(x) !== null || OUT.test(x) || hoursIn(x).length > 0 || /\b(late|extend till|let me know if that'?s possible|helpful)\b/i.test(x), true)

  // Before booking
  if (!s.booked) {
    const gone = /\b(no longer|not) (available|showing|open)\b|\bunavailable\b|\bdates?\b.{0,20}\bnot\b/i
    const open = (x: string) => (ROOMISH.test(x) || /\bbook\b.{0,25}\b(today|tomorrow|tonight|dates?)\b/i.test(x)) && ABOUT_ROOM.test(x) && !FACILITY.test(x) && (!COUPLES.test(x) || /\b(today|tomorrow|tonight|\d{1,2})\b/i.test(x)) && !gone.test(x)
    const price = /\b(what('?s| is| are)? (is )?the (price|rate|cost)|price|prices|pricing|how much)\b/i
    if (gone.test(t)) add(say("datesGone"), has(gone))
    else if (t.split(/\n|(?<=[?.!])\s/).some(open)) add(say("dates"), open)
    if (price.test(t) && !/\b(discount|reduc\w*|best|less|extra|higher|same|per person|distance|reconsider|affordable|high|cheap\w*|diff\w*|double)\b/i.test(t)) add(say("price"), has(price))
    const phone = /\b(your|ur|contact|phone|mobile|whats ?app) (no|number|num|details?)\b/i
    if (phone.test(t)) add(say("noPhone"), has(phone))
    const about = /\b(know|tell me|details?) about (the|your|this) (property|place|room|flat|bnb|airbnb)\b/i
    const area = fact(/^we're (in|on|at|near) /i), what = fact(/^(the (studio|penthouse|villa|farmstay) (is for|has (\d|a (queen|king)))|a top-floor|there are \d bedrooms|you get)/i)
    if (about.test(t) && lang === "en" && area && what) add(`${what} ${area} ${say("ask")}`, has(about))
    if (/^\W*(hi|hello|hey|sir|mam|ma'am)?\W*(actually |just )?(i |we )?(need|want) (a |some |your )?help\W*$/i.test(t)) add(say("help"), () => true)
  }

  // Who may stay, and IDs
  const unmarried = /\bunmarried\b|\bnot married\b|\bcouples?\b/i
  const c = unmarried.test(t) && ALLOW.test(t), loc = LOCALS.test(t) && ALLOW.test(t)
  if (c || loc) add(say(c && loc ? "couplesLocals" : c ? "couples" : "locals"), (x) => unmarried.test(x) || LOCALS.test(x) || /\b(valid|local) id\b|\bissue\b|\bno issue\b/i.test(x))
  const ids = /\b(soft copy|hard copy|photo or pdf|pdf or photo)\b|\b(send|share|give|upload|show)\b.{0,25}\b(ids?|i'd|id'?s|aa?dhaa?r)\b|\b(ids?|i'd|aa?dhaa?r)\b.{0,30}\b(chahiye|share|send|here|during check ?-?in|number)\b/i
  const idsQ = (x: string) => ids.test(x) && (wantsAnswer(x) || ASKS.test(x)) && !/\b(pan ?card|guard|already)\b/i.test(x)
  if (idsQ(t)) add(say("ids"), (x) => ids.test(x) || /\b(photo|pdf|hard|number|format)\b/i.test(x))
  const crowd = t.match(/\b(accommodate|allow|for|we are|stay with|fit)\b.{0,12}\b(\d{1,2}) (guests?|people|persons?|adults?|members)\b/i)
  if (crowd && s.sleeps && Number(crowd[2]) > s.sleeps && /\baccommodate|allow|\?|fit\b/i.test(t)) add(lang === "en" ? `Sorry, this one is for ${s.sleeps} guests only.` : lang === "hinglish" ? `Sorry, yeh sirf ${s.sleeps} guests ke liye hai.` : `माफ़ कीजिए, यह सिर्फ़ ${s.sleeps} लोगों के लिए है।`, (x) => /\b(guests?|people|persons?|adults?|members|extra charges)\b/i.test(x))

  // Things to get ready. The chat stays unread, so the team sees what was promised.
  const ready = /\b(change|provide|arrange|keep|give|put)\b.{0,30}\b(bed ?sheets?|towels?|blankets?|pillows?)\b/i
  const promised = s.booked && s.arriving && ready.test(t) && /\b(please|pls|plz|kindly|can|need)\b/i.test(t)
  if (promised && !/\b(hairs?|dirty|stain\w*|smell\w*|ganda|gandi)\b/i.test(t)) add(say("sure"), has(ready))

  // About the place, in the words of its approved facts. They are in English, so only for a question in English.
  if (lang === "en") for (const f of FROM_FACTS) {
    const segments = segmentsOf(t).filter((x) => f.q.test(x) && !isTrouble(x) && (wantsAnswer(x) || ASKS.test(x) || /\b(ensure|know|need|rules?|available|allowed|is there)\b/i.test(x)))
    if (!segments.length || (promised && segments.every((x) => ready.test(x)))) continue
    const words = fact(f.fact)
    add(words, has(f.q))
    const last = out.at(-1)
    if (last && last.text === words) last.fact = true
  }
  return out
}

/** Said around a question; nothing to answer by itself. */
const GENERIC = /^\W*((please |pls |plz |kindly |so |and )*(let me know|confirm|tell me|help me|reply)\b.{0,60}|is (it|that|this) (possible|ok(ay)?|fine)( for you)?|possible|how are you( doing)?|(will|would) (it|that) (be )?(ok(ay)?|possible|fine)|if that('s| is)? (works?|ok(ay)?|possible)|please consider\b.{0,60})\W*$/i
const segmentsOf = (t: string) => t.replace(/(?<=\S) (?=also\b)/gi, "\n").split(/\n+|(?<=[?!])\s+|(?<=[a-z]{3}\.)\s+/i).map((x) => x.trim()).filter((x) => /[\p{L}\d]/u.test(x))

/** Null: nothing here that we know, or everything was already said today. */
export function knownReply(s: Situation): { text: string; /** The team still has something to do. */ open: boolean } | null {
  if (s.danger || assessByRules(s.question).level === "urgent") return null
  const t = s.question.replace(/’/g, "'").replace(/\(attachment[^)]*\)|\[Airbnb Support\]/gi, " ").replace(/[ \t]+/g, " ").trim()
  if (!t || t.length > 900) return null
  const trouble = isTrouble(t)
  const all = parts(s, t)
  const loose = segmentsOf(t).filter((x) => !GENERIC.test(x))
  // "The guard wants a code, I have not received any" is settled by the code itself.
  const broken = trouble && !(loose.some((x) => isTrouble(x)) && loose.every((x) => !isTrouble(x) || (s.room?.entry && all.some((p) => p.text.includes(s.room!.entry!) && p.hit(x)))))
  const found = broken ? all.filter((p) => !p.when) : all
  const fresh = found.filter((p) => !s.said.some((m) => m.toLowerCase().includes(p.text.toLowerCase())))
  if (!fresh.length || fresh.length < found.length) return null
  // A lone "price?" has its own lines, and a place we have no distance to is looked up on the map.
  if (found.length === 1 && found[0].text === KNOWN.price[langOf(s.question)] && asksStayPrice(s.question, false)) return null
  if ((asksDistance(t) || /\b(how|this|exactly) far\b|\bfar (from|exactly)\b|\bexact kms?\b/i.test(t)) && !found.some((p) => /\bkm\b/.test(p.text))) return null
  // With something broken, only answers about the place are added; a check-in line would sound deaf.
  if (broken && !s.booked && !found.some((p) => p.text === KNOWN.datesGone[langOf(s.question)])) return null
  const upkeep = (x: string) => s.booked && !s.arriving && /\bhouse ?keeping\b/i.test(x) && /\b(need|want|send|please|pls)\b/i.test(x)
  const rest = loose.filter((x) => upkeep(x) || (wantsAnswer(x) || ASKS.test(x) || isTrouble(x)) && !found.some((p) => p.hit(x)))
  const lang = langOf(s.question)
  const text = (fresh.length === 1 && fresh[0].fact && !broken ? [yesOrSorry(t, fresh[0].text)] : fresh.map((p) => p.text)).reduce((all, p) => all + (all ? (/\n/.test(p) || /\n/.test(all) ? "\n\n" : " ") : "") + p, "")
  const join = /\n/.test(text) ? "\n\n" : " "
  if (broken && s.booked) {
    const phone = sharePhone(s)
    return phone ? { text: `${SORRY[lang]}${text}${join}${MANAGER[lang](phone)}`, open: true } : null
  }
  const openItem = text.includes(KNOWN.sure[lang])
  if (!rest.length) return { text, open: openItem }
  // More unknown than known: one answer and a phone number would be an odd reply.
  if (rest.length > found.length + 1) return null
  const phone = sharePhone(s)
  return s.booked ? (phone ? { text: `${text}${join}${REST[lang](phone)}`, open: true } : null) : { text: `${text}${join}${TEAM[lang]}`, open: true }
}
