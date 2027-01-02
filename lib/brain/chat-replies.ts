// What a good host says when the guest did not ask anything: thanks, "we will reach by 7", an ID photo, "it was lovely".
// PURE, no model. Nothing here states a fact or promises a thing; questions, problems and danger are answered elsewhere.
// Each line goes out once a day per chat, so "ok" and "thanks" never become a conversation with a machine.

import { assessByRules } from "@/lib/safety/detect"
import { EARLY, LATE_ARRIVAL, MORNING, isTrouble, langOf, wantsAnswer, type Situation } from "./fixed-replies"

type Lines = { en: string; hinglish: string; hi: string }
export const CHAT: Record<"loved" | "welcome" | "seeYou" | "arrived" | "inside" | "photo" | "book" | "cancelled" | "noted" | "enquiry" | "early", Lines> = {
  loved: { en: "Thank you so much, that means a lot to us! We'd love to host you again 🙂", hinglish: "Thank you so much, sunke bahut accha laga! Phir zaroor aaiyega 🙂", hi: "बहुत-बहुत धन्यवाद, सुनकर बहुत अच्छा लगा! फिर ज़रूर आइएगा 🙂" },
  welcome: { en: "You're most welcome! Just message here if you need anything.", hinglish: "Aapka swagat hai! Kuch bhi chahiye ho toh yahin message kar dijiye.", hi: "आपका स्वागत है! कुछ भी चाहिए हो तो यहीं मैसेज कर दीजिए।" },
  seeYou: { en: "Great, thanks for telling us! Have a safe trip, see you soon.", hinglish: "Great, batane ke liye thank you! Aaram se aaiye, milte hain.", hi: "बताने के लिए धन्यवाद! आराम से आइए, मिलते हैं।" },
  arrived: { en: "Welcome! If you need the entry details or any help, just message here.", hinglish: "Welcome! Entry details ya koi bhi help chahiye toh yahin message kar dijiye.", hi: "आपका स्वागत है! एंट्री डिटेल्स या कोई भी मदद चाहिए तो यहीं मैसेज कर दीजिए।" },
  inside: { en: "Lovely, welcome! Make yourself at home, and message here if you need anything.", hinglish: "Welcome! Aaram se rahiye, kuch bhi chahiye ho toh yahin message kar dijiye.", hi: "आपका स्वागत है! आराम से रहिए, कुछ भी चाहिए हो तो यहीं मैसेज कर दीजिए।" },
  photo: { en: "Thank you, we've got it. Our team will have a look.", hinglish: "Thank you, mil gaya. Hamari team dekh legi.", hi: "धन्यवाद, मिल गया। हमारी टीम देख लेगी।" },
  book: { en: "That's great! Just pick your dates on the listing and book. Anything you'd like to know before that?", hinglish: "Bahut badhiya! Listing pe apni dates choose karke book kar lijiye. Usse pehle kuch puchna hai?", hi: "बहुत बढ़िया! लिस्टिंग पर अपनी तारीखें चुनकर बुक कर लीजिए। उससे पहले कुछ पूछना है?" },
  cancelled: { en: "No problem at all. Hope we get to host you another time!", hinglish: "Koi baat nahi. Agli baar zaroor aaiyega!", hi: "कोई बात नहीं। अगली बार ज़रूर आइएगा!" },
  noted: { en: "Noted, thank you! Just message here if you need anything.", hinglish: "Ji, noted! Kuch bhi chahiye ho toh yahin message kar dijiye.", hi: "जी, नोट कर लिया! कुछ भी चाहिए हो तो यहीं मैसेज कर दीजिए।" },
  /** They only tell us a time, and it is before the room is ready. */
  early: EARLY,
  enquiry: { en: "Thanks for the message! Our team will get back to you here soon.", hinglish: "Message ke liye thank you! Hamari team aapko yahin jaldi reply karegi.", hi: "मैसेज के लिए धन्यवाद! हमारी टीम आपको यहीं जल्दी जवाब देगी।" },
}
export type Chat = keyof typeof CHAT

/** Written by the booking site, not by the guest. */
const SITE = /^(the )?(reservation has been cancelled|alteration request (accepted|declined|sent)|accepted|\[airbnb support\])\.?$|^you will check in \d|automatically translated from/i
const ATTACHMENT = /\(attachment[^)]*\)|^image sent$/gim
const LOVED = /\b(loved|lovely|amazing|awesome|wonderful|fantastic|excellent|comfortable stay|great stay|(was|very|so|really) (nice|good|great|perfect)|liked (the|your) (place|stay|property)|\d+ stars?|definitely (come|book)|recommend|accha laga|mast|badhiya)\b|बहुत अच्छ/i
const SMALL = new Set("ok okay okk okkk k kk oky okh ohk okey okies alright alrighty sure yes yeah yea yep yess yah yahh yup haan han ha ji no noted cool great perfect fine nice done good got it its thats that is will do thank thanks thanku thankyou thanq thx ty you u so much a lot for your the help reply response quick fast understood clear now then and too very well welcome problem worries issue issues not np all right sir mam maam madam bro brother bhai bhaiya team host dear please already shared sent confirming confirmation information info clarifying hi hello hey i we have just ill i'll let know".concat(" ma'am thnks thabks see copied").split(" "))
const SHORT = new Set([...SMALL].map((w) => w.replace(/(.)\1+/g, "$1")))
const COMING = /\b(reach|reaching|arrive|arriving|arrival|coming|on (the|our|my) way|otw|check(ing)?[ -]?in|visiting|(i|we|'ll|will) be there|eta|landed|leaving for|running late)\b|\bpahuch\w*|\baa (rahe|raha|rahi)\b/i
const HERE = /\b((have|has|ve|already|just|we|i|im|i'm|are|am) )?(reached|arrived)\b|\bwe are here\b|\bi am here\b|\bpahuch (gaye|gaya|gayi)\b/i
const IN = /\b(checked[ -]?in|check[ -]?in done|in the (flat|room|studio|villa))\b/i
const BOOK = /\b(book|booking|reserve|interested|need (a |the )?(room|flat|bnb|place)|want (a |the )?(room|flat|bnb|place)|looking for|want(ed)? to (stay|visit)|like to stay)\b/i
const CANCEL = /\b(cancel+ed|cancel+ing|cancel this|not interested|another bnb|won'?t be possible|other (place|bnb))\b/i

const NOT_BOOK = /\b(cancel|deducted|not showing|unavailable|discount|price|not willing|talk|location|confirm|approval|check ?in|last time|he'?s|procedure|queries|refund|rules)\b/i
/** "9am", "10:30", "I will check in at 10.30": earlier than the room is ready. Evening and night times are not. */
const BARE_MORNING = /^\W*(around |by |at |after )?0?([5-9]|1[01])([:.]\d{2})?( ?(to|-) ?1[01]([:.]\d{2})?)? ?(a\.?m)?\W*$/i
const tooEarly = (t: string): boolean => /\bcheck[ -]?in time (is|will be|would be) (around )?(0?[5-9]|1[01])([:.][0-2]\d)?(?! ?p)\b/i.test(t) || !LATE_ARRIVAL.test(t) && !/\b(after 1[12]|1[12][:.](3|4|5)\d|pm|p\.m|evening|night|otw|minutes?)\b/i.test(t) && (BARE_MORNING.test(t) || (/\b(check[ -]?in|reach\w*|arriv\w*|come|coming|be there)\b/i.test(t) && (MORNING.test(t) || /\b(0?[5-9]|1[01])([:.]\d{2})? ?(check|am)\b/i.test(t))))
const same = (w: string) => w.replace(/(.)\1+/g, "$1")
const words = (t: string) => t.toLowerCase().replace(/’/g, "'").match(/[\p{L}\p{M}\p{N}']+/gu) ?? []

/** Which line fits. Null: a question, a problem, a possible danger, or the site's own notice. */
export function chatKind(text: string, x: { booked: boolean; past: boolean; arriving: boolean }): Chat | null {
  const lines = text.split("\n").map((l) => l.trim()).filter(Boolean)
  if (lines.length && lines.every((l) => SITE.test(l))) return null
  const photo = new RegExp(ATTACHMENT.source, "im").test(text)
  const t = text.replace(ATTACHMENT, " ").trim()
  const care = assessByRules(t).level
  if (care === "urgent" || (x.booked && (care !== "none" || isTrouble(t))) || (t && wantsAnswer(t))) return null
  if (!x.booked && !x.past && CANCEL.test(t)) return "cancelled"
  if (LOVED.test(t) && !/\b(but|only|except|need|confirm|book)\b/i.test(t) && !isTrouble(t)) return "loved"
  const all = words(t)
  const small = all.every((w) => SHORT.has(same(w))) || (all.length <= 5 && /^(thank|thx)/.test(all[0] ?? ""))
  if (x.past) return small && /thank|thx/i.test(t) ? "loved" : null
  if (photo) return x.booked ? "photo" : "enquiry"
  if (all.length && all.every((w) => /^(h+i+|h+e+y+|hell?o+|hlo+|namaste|sir|mam|maam|ma'am|dear|bro|team)$/.test(w))) return null
  if (small) return "welcome"
  if (x.arriving && tooEarly(t)) return "early"
  if (!x.booked) return BOOK.test(t) && !NOT_BOOK.test(t) ? "book" : "enquiry"
  if (IN.test(t) && !/\bnot\b/i.test(t)) return "inside"
  if (HERE.test(t)) return "arrived"
  return COMING.test(t) ? "seeYou" : "noted"
}

export const isChat = (body: string, kind: Chat): boolean => Object.values(CHAT[kind]).some((l) => body.includes(l))
/** "Ok" and "thanks" after any friendly line of ours need no second one. */
export function chatReply(s: Situation, past: boolean): { kind: Chat; text: string } | null {
  const kind = s.danger ? null : chatKind(s.question, { booked: s.booked, past, arriving: s.arriving })
  // "Our team will get back to you": said once, however it began.
  if (kind === "enquiry" && s.said.some((m) => /Our team will get back|team aapko yahin|टीम आपको यहीं/.test(m))) return null
  if (!kind || s.said.some((m) => isChat(m, kind) || (kind === "welcome" && (Object.keys(CHAT) as Chat[]).some((k) => isChat(m, k))))) return null
  return { kind, text: CHAT[kind][langOf(s.question)] }
}
