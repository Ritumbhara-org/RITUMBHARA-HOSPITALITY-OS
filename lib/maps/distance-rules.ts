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

/** Map links that carry the pin itself (…!3d26.89!4d75.69). Short links do not. */
export function pointInLink(url: string | null | undefined): Point | null {
  const m = url?.match(/!3d(-?\d+\.\d+)!4d(-?\d+\.\d+)/)
  return m ? { lat: Number(m[1]), lng: Number(m[2]) } : null
}

export interface Leg { name: string; metres: number; seconds: number }
const km = (m: number) => (m < 950 ? "less than 1" : m < 3000 ? String(Math.round(m / 100) / 10) : String(Math.round(m / 1000)))
const minutes = (s: number) => Math.max(5, Math.round(s / 300) * 5)
const time = (s: number, h: string, m: string) => { const n = minutes(s); return n < 60 ? `${n} ${m}` : `${Math.floor(n / 60)} ${h}${n % 60 ? ` ${n % 60} ${m}` : ""}` }

export function distanceReply(legs: Leg[], question: string, source = "Google Maps"): string {
  const lang = langOf(question)
  const clean = (n: string) => n.replace(/\s+/g, " ").slice(0, 60)
  const one = {
    en: (l: Leg) => `${clean(l.name)} is about ${km(l.metres)} km from us, around ${time(l.seconds, "hr", "min")} by car.`,
    hinglish: (l: Leg) => `${clean(l.name)} yahan se lagbhag ${km(l.metres)} km hai, car se ${time(l.seconds, "ghante", "min")} lagte hain.`,
    hi: (l: Leg) => `${clean(l.name)} यहाँ से लगभग ${km(l.metres).replace("less than 1", "1")} किमी है, कार से ${time(l.seconds, "घंटे", "मिनट")} लगते हैं।`,
  }[lang]
  const end = { en: `This is from ${source}, traffic can change it.`, hinglish: `Ye ${source} ke hisaab se hai, traffic me time badal sakta hai.`, hi: `यह ${source} के अनुसार है, ट्रैफ़िक से समय बदल सकता है।` }[lang]
  return `${legs.map(one).join(" ")} ${end}`
}
