// Recognises "don't remind me" in a guest's own words: English, Hinglish and Hindi. Pure.
//
// The message is read clause by clause, and a clause must be an opt-out from start to finish. That keeps
// "we will never forget this stay" or "please stop the AC noise" from switching anyone's reminders off.

// Politeness and lead-ins that do not change the meaning.
const FILLER =
  /\b(please|pls|plz|kindly|sir|madam|maam|hi|hello|hey|dear|team|thanks|thank you|ok|okay|sorry|just|so|and|also|now|can you|could you|would you|will you|i want you to|i would like you to|id like you to|you to)\b/g

const WHAT = "(?:(?:any|more|these|this|those|such|the|your|feedback|whatsapp|further|automated) )*(?:reminders?|messages?|msgs?|texts?|notifications?|follow ?ups?)"
const TAIL = "(?: (?:again|any ?more|in future|to me|me|on this number|to this number))*"

const PATTERNS = [
  `never (?:remind|message|msg|text|contact|ping|whatsapp|disturb)(?: (?:me|us))?${TAIL}`,
  `(?:dont|do not|no need to) (?:ever )?(?:remind|message|msg|text|contact|ping|whatsapp|disturb)(?: (?:me|us))?${TAIL}`,
  `(?:dont|do not|never) (?:ever )?send(?: (?:me|us))?(?: ${WHAT})${TAIL}`,
  `(?:dont|do not|never) (?:ever )?send (?:me|us)${TAIL}`,
  `stop (?:reminding|messaging|msging|texting|contacting|pinging|disturbing|spamming)(?: (?:me|us))?${TAIL}`,
  `stop(?: sending)?(?: (?:me|us))? ${WHAT}${TAIL}`,
  `stop(?: feedback)?`,
  `(?:no|no more|no further) (?:more )?(?:feedback )?(?:reminders?|messages?|msgs?)${TAIL}`,
  `(?:i )?(?:dont|do not) (?:want|need|wish to receive)(?: to (?:get|receive))? ${WHAT}${TAIL}`,
  `(?:i (?:want to )?)?(?:unsubscribe|opt ?out|opted out)(?: me)?(?: of (?:this|these|reminders))?${TAIL}`,
  `remove (?:me|my number)(?: from (?:your|this|the) (?:list|reminders))?${TAIL}`,
  // Hinglish
  `(?:(?:dobara|phir|aage|ab|mujhe|koi|aur) )*(?:(?:message|messages|msg|sms|reminder|reminders|yaad) )+(?:mat|na) (?:bhejo|bhejna|bhejiye|bheje|karo|karna|kijiye|karen|dilao|dilana|dilaiye)(?: (?:dobara|please))?`,
  `(?:(?:dobara|phir|aage|ab|mujhe) )*mat (?:bhejo|bhejna|bhejiye)(?: (?:dobara|message|msg))?`,
  // Hindi
  `(?:(?:दोबारा|फिर|आगे|अब|मुझे|कोई|और) )*(?:(?:मैसेज|संदेश|रिमाइंडर|याद) )+(?:मत|न|ना) (?:भेजें|भेजो|भेजना|भेजिए|भेजिये|करें|करो|करना|कीजिए|दिलाएं|दिलाओ|दिलाना)`,
  `(?:(?:दोबारा|फिर|आगे|अब|मुझे) )*मत (?:भेजें|भेजो|भेजना|भेजिए|भेजिये)`,
].map((p) => new RegExp(`^(?:${p})$`))

function normalise(clause: string): string {
  return clause
    .toLowerCase()
    .replace(/['’‘`]/g, "")
    .replace(/[^\p{L}\p{M}\p{N}\s]/gu, " ")
    .replace(FILLER, " ")
    .replace(/\s+/g, " ")
    .trim()
}

function isOptOutClause(clause: string): boolean {
  const n = normalise(clause)
  return !!n && PATTERNS.some((p) => p.test(n))
}

/**
 * Splits a message into the opt-out and whatever else it says. "The room was dirty. Never remind me." is both:
 * the reminders stop and the complaint is still kept.
 */
export function splitOptOut(text: string): { optOut: boolean; rest: string } {
  const parts = text.split(/([.!?;,\n।]+|\s+(?:but|lekin|magar|लेकिन)\s+)/i)
  let optOut = false
  const kept: string[] = []
  for (let i = 0; i < parts.length; i += 2) {
    const clause = parts[i]
    if (isOptOutClause(clause)) optOut = true
    else if (normalise(clause)) {
      // Keep the punctuation that ended the clause, but not a "but" that only led into the opt-out.
      const end = (parts[i + 1] ?? "").trim()
      kept.push(clause.trim() + (/^[.!?;,।]$/.test(end) ? end : ""))
    }
  }
  return { optOut, rest: optOut ? kept.join(" ").replace(/[,;]$/, "").trim() : text.trim() }
}
