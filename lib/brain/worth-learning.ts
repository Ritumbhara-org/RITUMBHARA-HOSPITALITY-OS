// Which suggestions from chats are worth the owner's time. PURE. The model is told the same, but this has the last word.

/** Check-in and check-out times are the owner's rules; in a chat they are one guest's exception. */
const STAY = /\bcheck.{0,2}(in|out)\b|\barriv(e|al)\b/i
const WHEN = /\d ?(am|pm|a\.m|p\.m|baje)\b|\b(early|earlier|late|later|noon|midnight)\b|\d[:.]\d\d/i
/** One guest or one booking, or something already done or agreed. */
const ONE_GUEST = /\b(the|this|that|your) (guest|guests|booking|reservation|stay)('s|’s)?\b.{0,40}\b(is|are|was|were|has|have|had|will|id|ids)\b|\b(has|have) been (verified|confirmed|booked|sent|shared|received|arranged|informed|paid)\b|\b(today|tomorrow|tonight|yesterday|right now|at the moment|currently|this (time|week|month))\b/i
/** A full address tells anyone which door it is; the OS sends it to booked guests itself. */
const ADDRESS = /\b(flat|studio|room|villa|apartment) ?(no|number)\b\.? ?\d|\baddress (is|of)\b|\b\d{6}\b|https?:|\bgoo\.gl\b|\bblock [a-z]?\d.{0,30}\bfloor\b/i

export function worthLearning(raw: string): boolean {
  // The model writes narrow spaces and long hyphens ("12\u202fpm", "Check\u2011in").
  const text = raw.replace(/\s+/g, " ").replace(/[\u2010-\u2015]/g, "-")
  return !(STAY.test(text) && WHEN.test(text)) && !ONE_GUEST.test(text) && !ADDRESS.test(text)
}

const PLAIN = new Set("the a an and or of in on at to for is are be there it its this that with by from can may also any all has have unit studio villa room property place apartment guest guests provide provided provides available offer offered offers give given allowed allow we our you your do does not no".split(" "))
const stem = (w: string) => w.replace(/(ies)$/, "y").replace(/(s)$/, "")
const core = (s: string) => new Set((s.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).filter((w) => !PLAIN.has(w)).map(stem))
const says = (s: string) => /\b(no|not|never|without|cannot)\b|n['’]t\b/i.test(s)

/** The same thing in other words. A "yes" against a known "no" is not the same: that one the owner should see. */
export function alreadyKnown(known: string, text: string): boolean {
  const [k, t] = [core(known), core(text)]
  // Sentence by sentence, so a "not" about something else does not count.
  return t.size > 0 && [...t].every((w) => k.has(w)) && known.split(/(?<=[.!?])\s+/).some((part) => { const p = core(part); return [...t].some((w) => p.has(w)) && says(part) === says(text) })
}
