// Word checks for guest messages in English, Hindi and Hinglish. No model is involved, so they work when the AI is down.
//
// Deliberately generous: a false alarm costs a phone call, a miss can cost much more.

import { isUrgent as isUrgentEnglish } from "@/lib/feedback/tickets"
import { likelyComplaint } from "@/lib/feedback/classify"

// Harmless uses of the trigger words, removed before matching.
const HARMLESS =
  /\b(fire\s*(extinguisher|exit|stick|tv|pit|place)|campfire|police\s+(verification|station\s+(address|distance|kahan))|emergency\s+(contact|number|exit)s?|fire\s*cracker shop|smoking\s+(area|zone|allowed))\b/gi

const URGENT_EXTRA = new RegExp(
  [
    // English
    "\\b(emergency|help me|need help urgently|sos|in danger|not safe|attack(ed|ing)?|intruder|break[- ]?in|broke in|broken into|burglar\\w*|missing (laptop|phone|wallet|purse|bag|jewell?ery|cash|money|passport)|(someone|somebody|stranger|unknown (man|person)|strange (man|person))\\b.{0,30}\\b(in my room|entered|at my door|knocking|following)|smoke\\b|smoking from|spark(s|ing)|burning smell|smell of (gas|burning)|gas (smell|leaking)|leaking gas|electrocut\\w*|got a shock|fainted|unconscious|not breathing|heart attack|accident|ambulance|hurt badly|molest\\w*|stalk\\w*|threaten\\w*|violence|fight(ing)? (outside|in))",
    // Hinglish
    "\\b(chori|chor\\b|churaya|chura (liya|li|gaya|gya)|loot\\w*|aag\\b|aag lag|dhua+n?|gas (ki )?(leak|nikal|smell|badboo|boo)|current (lag|maar)|shock lag|khatra|khatre|bachao|madad (karo|chahiye)|maar ?peet|maara|jhagda|chhed\\w*|chot lag|khoon|behosh|ambulance|police (bulao|bulaiye|ko bulao)|ghus (gaya|gya|aaya)|koi (kamre|room) (me|mein))",
  ].join("|"),
  "i",
)

const URGENT_HINDI = /चोरी|चोर |चुरा|लूट|आग|धुआ|धुँआ|धुआँ|गैस लीक|गैस की (बदबू|गंध)|करंट|खतरा|खतरे|बचाओ|मदद (करो|करिए|कीजिए|चाहिए)|पुलिस|मारपीट|झगड़ा|छेड़|चोट|खून|बेहोश|एम्बुलेंस|घुस (गया|आया)/

export function isUrgentMessage(text: string): boolean {
  const cleaned = String(text || "").replace(HARMLESS, " ")
  return isUrgentEnglish(cleaned) || URGENT_EXTRA.test(cleaned) || URGENT_HINDI.test(cleaned)
}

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
