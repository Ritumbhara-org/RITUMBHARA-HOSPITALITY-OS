// How our replies sound. PURE. Taken from how the team really writes to guests: a few plain words, the answer first,
// hardly any greetings or emojis. Style only: every example is invented and is never a source of facts.

import { CHANNELS, type InboxChannelId } from "./channels"

export const VOICE = `HOW TO WRITE: like a friendly host typing on their phone, not like a company.
- Answer first, in the first few words: "Yes, ...", "No, ...", "It's ...".
- Say the answer to what they asked, then the condition: "Can we order food?" is "Yes, ..." first, how to collect it after.
- When it is a no and the facts hold something else that helps, offer it in the same line.
- One short line is normal, two at most, under 25 words. Go longer only when they asked several things.
- Everyday words, contractions, "we" and "you". Match how the guest writes.
- Hindi in English letters ("milega kya", "kar sakte hai") gets Hindi in English letters back, never plain English.
- Greet only when this is the first message of the chat. Do not repeat their question or use their name every time.
- No emoji normally, one at most.
- Never write: "Thank you for reaching out", "We are delighted", "Kindly", "Please note", "Rest assured", "feel free to", "do not hesitate", "I hope this helps", "valued guest".
- Never say you are a person, and never say you checked or did something you did not do.
EXAMPLES OF THE STYLE (not facts, never repeat their content):
"Is the lift working?" -> "Yes, it's working."
"Do you have a toaster and a blender?" -> "Toaster yes, it's on the shelf. No blender though, sorry."
"sofa hai kya room me?" -> "Haan ji, sofa hai."
"kya hum room me cycle rakh sakte hai" -> "Nahi ji, room me nahi, neeche stand me rakh sakte hain."`

// ---------------------------------------------------------------- price

const WORDS = "hi hii hello hey sir mam maam madam ji bhai please pls plz ok okay and so toh to tell me share send can could you u i we know want what whats what's will be also is the are of for from till per a an one two three this that your ur its it on in at much how price prices pricing rate rates rent cost charges tariff total full room rooms studio flat apartment villa farmhouse place property stay night nights day days week weekend today tomorrow tonight guest guests person persons people adults couple kitna kitne ka ki ke hai h kya hoga batao bataiye bata do dijiye din raat ek aaj kal log jan january feb february mar march apr april may jun june jul july aug august sep sept september oct october nov november dec december st nd rd th".split(" ")
const PLAIN = new Set(WORDS)
const PRICE = /\b(price|prices|pricing|rate|rates|rent|cost|charges|tariff|how much|kitna|kitne)\b/
const HINGLISH = /\b(kitna|kitne|ka|ki|ke|hai|kya|toh|batao|bataiye|bata|hoga|aaj|bhai)\b/

/**
 * Only the plain "what does the stay cost" question. One word outside the list (food, chef, late, extra, discount, best,
 * available...) and it is about something else, so a person answers.
 */
export function asksStayPrice(text: string, chatStarted: boolean): boolean {
  const t = text.toLowerCase().replace(/’/g, "'")
  if (!PRICE.test(t) || /₹|\d{3,}|\b(is|are) (this|that|it)\b/.test(t)) return false
  const words = t.replace(/(\d+)(st|nd|rd|th)\b/g, "$1").match(/[\p{L}\p{M}']+/gu) ?? []
  if (words.length > 25 || !words.every((w) => PLAIN.has(w))) return false
  // "How much?" after the host wrote something is usually about that, not about the stay.
  return !chatStarted || /\b(price|prices|pricing|rent|tariff|room|studio|night|nights|stay)\b/.test(t)
}

const SITES: InboxChannelId[] = ["AIRBNB", "BOOKING_COM", "AGODA", "EXPEDIA", "MAKEMYTRIP"]

const PRICE_ENGLISH = ["It's on {site}. Just put in your dates and you'll see the total.", "You'll see it on the {site} listing, pick your dates and it shows the full price.", "The price is on {site} itself. Add your dates and guests and it'll show the total."]
const PRICE_HINGLISH = ["Price {site} pe hi hai, apni dates daaliye toh total dikh jayega.", "{site} pe listing me dates select kar lijiye, poora price wahi dikhega."]
/** Said already in this chat, whichever line it was. */
export const isPriceReply = (body: string): boolean => [...PRICE_ENGLISH, ...PRICE_HINGLISH].some((l) => body.includes(l.split("{site}")[1]))

/** The price is never quoted: the listing shows the right one for their dates. Null where there is no listing to point to. */
export function priceReply(channel: InboxChannelId, question: string, seed: string): string | null {
  if (!SITES.includes(channel)) return null
  const site = CHANNELS[channel].label
  const lines = (HINGLISH.test(question.toLowerCase()) ? PRICE_HINGLISH : PRICE_ENGLISH).map((l) => l.replace("{site}", site))
  // The same message always gets the same line; different guests get different ones.
  return lines[[...seed].reduce((n, c) => (n * 31 + c.charCodeAt(0)) >>> 0, 7) % lines.length]
}
