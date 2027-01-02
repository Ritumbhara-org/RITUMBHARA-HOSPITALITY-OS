// "How far is ... from your place?" PURE. Numbers come from Google Maps and the words from here; no model writes either.

import { langOf } from "@/lib/brain/fixed-replies"

const DISTANCE = /\b(how far|how much distance|distance|kitn[aei] (door|dur)|door hai|how (long|much time) .{0,25}\b(to reach|to get|from|drive))\b|कितनी दूर|दूरी/i
export const asksDistance = (text: string): boolean => DISTANCE.test(text)

export interface Point { lat: number; lng: number }
export interface Found { name: string; point: Point }

const words = (s: string): string[] => s.toLowerCase().normalize("NFKD").match(/[\p{L}\p{N}]{2,}/gu) ?? []
const SMALL = new Set(["the", "of", "and", "in", "at", "jaipur", "alwar", "rajasthan", "india", "near"])
const main = (s: string) => words(s).filter((w) => !SMALL.has(w))

/** The place has to be something the guest wrote, not something the model thought of. */
export const saidByGuest = (place: string, text: string): boolean => {
  const said = new Set(words(text))
  return words(place).length > 0 && words(place).every((w) => said.has(w))
}

/** What Maps found has to be what was asked: a shared word, or its initials (JECC: Jaipur Exhibition & Convention Centre). */
export function sameplace(asked: string, found: string): boolean {
  const a = main(asked)
  const f = words(found)
  if (!a.length) return words(asked).some((w) => f.includes(w))
  const initials = f.filter((w) => !["the", "of", "and", "in", "at"].includes(w)).map((w) => w[0]).join("")
  return a.some((w) => f.includes(w) || (w.length >= 3 && initials.includes(w)))
}

const GENERIC = new Set(["railway", "station", "airport", "bus", "stand", "metro", "mall", "market", "hospital", "temple", "fort", "city", "centre", "center", "hotel", "restaurant", "park"])
/**
 * Stricter, for the free map, which has many namesakes: every word asked must be in the name (a city word may be missing),
 * and "railway station" alone is not a name. Returns how many words the name adds, or null when it is not the place.
 */
export function extraWords(asked: string, found: string): number | null {
  const all = words(asked).filter((w) => !["the", "of", "and", "in", "at", "near"].includes(w))
  if (all.every((w) => GENERIC.has(w))) return null
  const f = words(found)
  const named = all.filter((w) => !SMALL.has(w))
  const need = named.some((w) => !GENERIC.has(w)) ? named : all
  if (need.every((w) => f.includes(w))) return main(found).filter((w) => !all.includes(w)).length
  return need.length === 1 && need[0].length >= 3 && sameplace(asked, found) ? 0 : null
}
export const straightKm = (a: Point, b: Point): number => Math.hypot((a.lat - b.lat) * 111, (a.lng - b.lng) * 111 * Math.cos((a.lat * Math.PI) / 180))

/** Map links that carry the pin itself (…!3d26.89!4d75.69). Short links do not. */
export function pointInLink(url: string | null | undefined): Point | null {
  const m = url?.match(/!3d(-?\d+\.\d+)!4d(-?\d+\.\d+)/)
  return m ? { lat: Number(m[1]), lng: Number(m[2]) } : null
}

/** seconds is null when the map knows no traffic: an empty-road time would mislead. */
export interface Leg { name: string; metres: number; seconds: number | null }
const km = (m: number) => (m < 950 ? "less than 1" : m < 3000 ? String(Math.round(m / 100) / 10) : String(Math.round(m / 1000)))
const minutes = (s: number) => Math.max(5, Math.round(s / 300) * 5)
const time = (s: number, h: string, m: string) => { const n = minutes(s); return n < 60 ? `${n} ${m}` : `${Math.floor(n / 60)} ${h}${n % 60 ? ` ${n % 60} ${m}` : ""}` }

export function distanceReply(legs: Leg[], question: string, source = "Google Maps"): string {
  const lang = langOf(question)
  const clean = (n: string) => n.replace(/\s+/g, " ").slice(0, 60)
  const one = {
    en: (l: Leg) => `${clean(l.name)} is about ${km(l.metres)} km from us by road${l.seconds ? `, around ${time(l.seconds, "hr", "min")} by car` : ""}.`,
    hinglish: (l: Leg) => `${clean(l.name)} yahan se lagbhag ${km(l.metres)} km hai${l.seconds ? `, car se ${time(l.seconds, "ghante", "min")} lagte hain` : ""}.`,
    hi: (l: Leg) => `${clean(l.name)} यहाँ से लगभग ${km(l.metres).replace("less than 1", "1")} किमी है${l.seconds ? `, कार से ${time(l.seconds, "घंटे", "मिनट")} लगते हैं` : ""}।`,
  }[lang]
  const end = !legs.some((l) => l.seconds) ? { en: `(Distance from ${source})`, hinglish: `(Distance ${source} se)`, hi: `(दूरी ${source} से)` }[lang] : { en: `This is from ${source}, traffic can change it.`, hinglish: `Ye ${source} ke hisaab se hai, traffic me time badal sakta hai.`, hi: `यह ${source} के अनुसार है, ट्रैफ़िक से समय बदल सकता है।` }[lang]
  return `${legs.map(one).join(" ")} ${end}`
}
