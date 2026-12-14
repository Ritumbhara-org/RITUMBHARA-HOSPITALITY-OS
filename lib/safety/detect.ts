// Word rules for guest messages in English, Hindi and Hinglish. No model is involved, so they work when the AI
// is down. "urgent" alerts the team at once. "review" puts the message in front of a person without an alert.
//
// Deliberately generous: a false alarm costs a phone call, a miss can cost much more. Word rules will still miss
// things; lib/safety/assess.ts adds a model that can raise a concern and can never remove one.

import { isUrgent as isUrgentFeedback } from "@/lib/feedback/tickets"
import { likelyComplaint } from "@/lib/feedback/classify"

export type SafetyCategory = "FIRE" | "MEDICAL" | "SECURITY" | "OTHER"
export type SafetyLevel = "urgent" | "review" | "none"
export interface Assessment {
  level: SafetyLevel
  category: SafetyCategory
}

/** Lower case, no punctuation, stretched letters shortened, Hindi dots unified. */
export function normalise(text: string): string {
  return String(text || "")
    .normalize("NFD")
    .replace(/़/g, "") // nukta: दरवाज़ा and दरवाजा are one word
    .replace(/ँ/g, "ं") // chandrabindu
    .normalize("NFC")
    .toLowerCase()
    .replace(/[’‘`]/g, "'")
    .replace(/[^\p{L}\p{M}\p{N}' ]+/gu, " ")
    .replace(/(\p{L})\1{2,}/gu, "$1$1")
    .replace(/\s+/g, " ")
    .trim()
}

// Harmless uses of the trigger words, removed before matching.
const HARMLESS = new RegExp(
  [
    "\\bfire ?(extinguisher|exit|stick|tv|pit|place|table)s?\\b",
    // Spicy food, a blocked drain, a kitchen knife that will not cut, and booking a doctor.
    "\\b(muh|mooh|munh) (me|mein|m) aa?g( lag (gayi|gaya))?\\b|\\baa?g lag (gayi|gaya) (muh|mooh|munh) (me|mein)\\b",
    "\\b(drain|sink|toilet|pipe|basin|washbasin|flush)( is| has)?( been)? chok(e|ed|ing)\\b",
    "\\bknife\\b(?=( in the kitchen)?( is| are)? (blunt|not sharp)\\b)",
    "\\bdoctor'?s? appointment\\b",
    "\\bcamp ?fire\\b",
    "\\bfire ?crackers?\\b",
    "\\baag (jalane|jalani|taapne|tapne|sekne)\\b",
    "\\bsmok(e|ing) (area|zone|allowed|room)\\b",
    // A detector is only worth a question when it is not sounding.
    "\\bsmoke (detector|alarm)s?\\b(?!.{0,25}(beep|ring|going off|sound|baj))",
    "\\bpolice (verification|station (address|distance|kahan))\\b",
    "\\bemergency (contact|number|exit)s?\\b",
    "\\bleak(ing)? ?proof\\b",
    "\\bpolice station\\b(?=.{0,15}\\b(far|near|nearby|kahan|door)\\b)",
    "\\bgun ?powder\\b",
    "\\bstole the show\\b",
    "\\baccident(al)? (cover|insurance|policy)\\b",
    "\\bfight (outside |night )?(screening|night|match)\\b",
    "\\bstole\\b(?= (my|our|the|their|his|her) hearts?\\b)",
  ].join("|"),
  "g",
)

const VALUABLES = "(laptop|phone|mobile|wallet(?! pouch)|purse|bag|luggage|jewell?e?ry|gold|cash|money|paise|passport|saman|samaan)"
const PERSON = "(someone|somebody|stranger|unknown (man|person)|strange (man|person)|a man|drunk (man|person|guy)|koi|aadmi|admi|ladka)"

const FIRE = [
  "\\bfire\\b",
  "\\baa?g lag|\\baag\\b|\\baag lgi",
  "\\bdhu+a+n?\\b",
  "\\bsmoke\\b|\\bsmoking from\\b",
  "\\bblaze\\b|\\bflames\\b|\\bfier\\b",
  "\\b(plug|socket|switch ?board|geyser|wire|microwave|heater|fridge|ac)\\b.{0,30}\\b(smoking|burst|sparking|blast\\w*)\\b",
  "\\bsomething is burning\\b|\\bburning smell\\b|\\bsmell of burning\\b|\\bkuch jal ra+h|\\bjalne ki\\b",
  "\\bspark(s|ing)?\\b|\\bshort ?circuit\\b|\\belectrocut|\\belectric(al)? shock\\b|\\bgot a shock\\b",
  "\\b(current|karant|shock) (lag|maar|mar)|\\bbijli ka (jha?tka|jhtka)\\b",
  "\\blpg\\b.{0,15}\\b(leak\\w*|smell|badbu|badboo|gandh)|\\bsmell(s|ing)?( of)?( the| some)? lpg\\b",
  "\\bgas\\b.{0,15}\\b(leak\\w*|lik\\b|smell|badbu|badboo|boo\\b|gandh|nikal)|\\b(leaking|smell of) gas\\b|\\bsmell(s|t|ed|ing)?( of| the| some)? gas\\b",
  "आग|धुआ|धुंआ|धुआं|जलने की|कुछ जल रहा|गैस (लीक|लिक|की (बदबू|गंध|महक))|करंट|शॉर्ट सर्किट|बिजली का झटका|चिंगारी",
]
const MEDICAL = [
  "\\bchoking\\b|\\bchoked on\\b|\\bchest\\b.{0,20}\\b(hurt\\w*|pain\\w*)",
  "\\b(saans|sans|saas) (lene|leni) (me|mein|m) (dikkat|taklee?f|pareshani|problem|mushkil)|सांस लेने में (दिक्कत|तकलीफ|परेशानी)",
  "\\bambulance\\b|\\bunconscious\\b|\\bbe ?hosh\\b|\\bfaint(ed|ing)?\\b|\\bcollaps\\w*",
  "\\bnot breathing\\b|\\b(can'?t|cannot|unable to) breathe\\b|\\bbreathing (problem|difficulty|issue)\\b|\\b(saans|sans|saas) (nahi|nhi|nahin|na|ruk|band|phool)",
  "\\bchest pain\\b|\\b(seene|sine) (me|mein) dard\\b|\\bheart attack\\b|\\bseizure\\b|\\b(daura|doura) pad",
  "\\bbleeding\\b|\\bkhoon\\b|\\binjur\\w*|\\bhurt (badly|seriously)\\b|\\bchot (lag|aa?yi)",
  "\\b(not|isn'?t) (waking|responding)\\b|\\buth nahi ra+h|\\bhosh (me|mein) nahi\\b",
  "\\b(need|call|get|send) (a |an )?doctor\\b|\\bdoctor (chahiye|chaiye|bulao|bulaiye)\\b",
  "\\baccident\\b(?!.{0,40}\\blate\\b)",
  "\\bsuicide\\b|\\bkill (myself|himself|herself)\\b|\\bend (my|his|her) life\\b|\\bmarna chaht",
  "एम्बुलेंस|बेहोश|सांस (नहीं|रुक|फूल)|सीने में दर्द|दिल का दौरा|दौरा पड|खून|चोट|डॉक्टर (चाहिए|बुला)|आत्महत्या|जान दे(ना|न|ने)",
]
const SECURITY = [
  "\\btheft\\b|\\bthie(f|ves)\\b|\\bstolen\\b|\\bstole\\b|\\brobbe(d|r|ry)\\b|\\bloot\\w*",
  "\\bch(o|oo)r+(i+|ee)?\\b|\\bchur+a+(ya|ye|yi)?\\b|\\bchura (li|liya|gaya|gya)\\b",
  "\\bburgl\\w*|\\bintruder\\b|\\bbreak ?in\\b|\\b(broke|broken) in(to)?\\b",
  `\\bmissing ${VALUABLES}\\b|\\b${VALUABLES}\\b.{0,25}\\b(gone|missing|gayab|gaayab|nahi mil|nhi mil|is not there|le ga?ya|le gayi)`,
  "\\b(someone|somebody|koi)\\b.{0,25}\\b(took|le ga?ya|le gayi|utha)",
  "\\bassault\\w*|\\battack\\w*|\\bharass\\w*|\\bmolest\\w*|\\bstalk\\w*|\\bchhe[dr]\\w*|\\b(peecha|pichha|picha|peechha) kar|\\bfollow(ing|ed) me\\b|\\b[zj]abardasti\\b|\\bthreaten\\w*|\\bdhamki\\b",
  "\\bviolence\\b|\\bmaar ?peet\\b|\\bmar ?pit\\b|\\bjhag(da|ra)\\b|\\bfight(ing)? (in|outside|going on)\\b",
  "\\bknife\\b|\\bgun\\b|\\bpistol\\b|\\bch(a|aa)ku\\b|\\bhathiyar\\b",
  `\\b${PERSON}\\b.{0,40}\\b(in (my|our|the) room|entered|at (my|our|the) (door|window)|outside (my|our|the) (door|window)|knocking|banging|trying to (open|enter|get)|darwaz\\w*)`,
  "\\b(darwaza|door)\\b.{0,20}\\b(peet|pit ra+h|tod|khatkhat)",
  "\\bghus (ga?ya|aa?ya|gay[ie])\\b|\\b(was|is) in my room\\b",
  "\\bunsafe\\b|\\bnot safe\\b|\\b(don'?t|do not) feel safe\\b|\\bin danger\\b|\\bkhat(a)?r[ae]\\b|\\bbachao+\\b|\\bbacha lo\\b|\\bpolice\\b",
  "चोरी|चोर |चोर$|चुरा|लूट|गायब|घुस (गया|आया|गए)|छेड|पीछा|जबरदस्ती|धमकी|मारपीट|झगड|चाकू|बंदूक|खतरा|खतरे|बचाओ|पुलिस|दरवाजा.{0,10}(पीट|तोड|खटखटा|खोल)",
]
const GENERAL = [
  "^((pls|plz|please|koi|someone|somebody) )*(help|hlp|helpp)( me| us)?( (pls|plz|please|now|urgent|urgently|someone|somebody|fast|jaldi))*$",
  "\\b(help|madad|madat) (urgent|urgently|immediately|jaldi)\\b|\\burgent help\\b|\\bneed help (urgently|now|immediately)\\b",
  "\\bemergency\\b|\\b(emrgency|emergancy|emergeny|emargency|imergency)\\b|\\bsos\\b",
  "\\b(madad|madat) (karo|kare|karen|kijiye|kariye|chahiye|chaiye)\\b",
  "मदद (करो|करें|करिए|कीजिए|चाहिए)|^(कृपया )?मदद$",
]
// Might be about safety. A person reads it; no alert goes out.
const AMBIGUOUS = [
  "\\b(scared|afraid|frightened|worried about (my|our) safety)\\b|\\bdarr? lag\\b|डर (लग|रहा)",
  "\\b(smell|smells|smelling|badbu|badboo)\\b|\\bsmoke (detector|alarm)\\b|बदबू",
  "\\b(missing|lost|kho ga?ya|kho gayi|gum ho)\\b|खो (गया|गई)",
  "\\b(not feeling (well|good)|feeling sick|unwell|vomit\\w*|fever|chakkar|tabiyat|ulti)\\b|तबीयत|बुखार|उल्टी|चक्कर",
  "\\b(fell|slipped|gir ga?ya|gir gayi)\\b|गिर (गया|गई)",
  "\\baccident\\b",
  "\\b(shouting|screaming|strange (noise|sound)|drunk|sharab)\\b|शराब",
  "\\bloud (bang|crash)\\b|\\bajee?b (si )?(aa?waa?z|awaaz)\\b|अजीब आवाज",
  "\\b(uneasy|uncomfortable) (about|with|around) (the |a )?(person|man|guy|neighbou?r)\\b",
  "\\b(stranger|unknown (man|person))\\b",
  "\\b(lock|door)\\b.{0,20}\\b(broken|not (locking|closing)|toot)",
  "\\bhelp\\b(?! ?(me |us )?(book|with|find|check|get|arrange|order|in\\b|to\\b|desk))",
]

const rx = (parts: string[]) => new RegExp(parts.join("|"), "u")
const RULES: [SafetyCategory, RegExp][] = [
  ["FIRE", rx(FIRE)],
  ["MEDICAL", rx(MEDICAL)],
  ["SECURITY", rx(SECURITY)],
  ["OTHER", rx(GENERAL)],
]
const REVIEW = rx(AMBIGUOUS)

export function assessByRules(text: string): Assessment {
  const cleaned = normalise(text).replace(HARMLESS, " ").replace(/\s+/g, " ").trim()
  if (!cleaned) return { level: "none", category: "OTHER" }
  const hit = RULES.find(([, pattern]) => pattern.test(cleaned))
  if (hit) return { level: "urgent", category: hit[0] }
  // The list that decides CRITICAL feedback is never narrower here.
  if (isUrgentFeedback(cleaned)) return { level: "urgent", category: "OTHER" }
  return { level: REVIEW.test(cleaned) ? "review" : "none", category: "OTHER" }
}

export const isUrgentMessage = (text: string): boolean => assessByRules(text).level === "urgent"

const PROBLEM = new RegExp(
  [
    "\\b(no (hot |warm )?(water|power|electricity|light|towels?|internet|wi-?fi|response|one (came|is coming))|not (yet )?(working|cleaned|clean|received|come|coming|fixed|resolved|cooling|heating|available|good|happy|acceptable)|(isn'?t|wasn'?t|doesn'?t|didn'?t|won'?t|can'?t|cannot|couldn'?t)\\s+(work\\w*|open|close|lock|flush|come|turn on|switch on)|still (not|no|waiting|broken|dirty|leaking)|leak\\w*|clogged|blocked|choked|stuck|damaged|stain\\w*|stink\\w*|insects?|ants?|rats?|mice|mosquito\\w*|lizard|noisy|too (loud|noisy|hot|cold|dirty)|overcharg\\w*|charged (twice|extra)|unacceptable|frustrat\\w*|pathetic|useless|unhappy|upset|angry|issue|problem|complaint)\\b",
    "\\b(nahi|nahin|nhi)\\s+(kar|chal|aa|aaya|aya|ho|hua|mil|mila|khul)\\w*",
    "\\b(band (hai|pada)|paani nahi|pani nahi|bijli nahi|dikkat|pareshani|shikayat|kharab|ganda|gandi|bekar|bakwas)\\b",
  ].join("|"),
  "i",
)
const PROBLEM_HINDI = /नहीं (चल|आ|हो|मिल|खुल)|बंद (है|पड़ा)|पानी नहीं|बिजली नहीं|दिक्कत|परेशानी|शिकायत|खराब|गंदा|गंदी|बेकार/

/** Might this be a complaint? Only ever used to put a message in front of a person, never to raise a ticket. */
export function problemSigns(text: string): boolean {
  const t = String(text || "")
  return likelyComplaint(t, null) || PROBLEM.test(t) || PROBLEM_HINDI.test(t)
}
