// Suggestions for management from what guests write. PURE: fixed counting rules, no AI, so every line can be checked.

import { OTHER } from "./topics"

export interface TopicCount { unitId: string; unit: string; topic: string; /** Different guests, not messages. */ guests: number; conversations: number }
export interface Idea { kind: "fix" | "earn" | "tell"; text: string; vars: Record<string, string | number>; weight: number }

/** Topics that usually mean something is not working or missing. */
const TROUBLE = ["Hot water", "Wi-Fi", "Air conditioning", "Power backup", "Cleaning and towels", "TV"]
const pct = (x: number) => Math.round(x * 100)

export function ideasFrom(counts: TopicCount[], days: number): Idea[] {
  const out: Idea[] = []
  const units = [...new Map(counts.map((c) => [c.unitId, c.conversations]))]
  const guests = units.reduce((a, [, n]) => a + n, 0)
  if (!guests) return out
  const total = (topic: string) => counts.filter((c) => c.topic === topic).reduce((a, c) => a + c.guests, 0)

  // A unit where a possible fault comes up at least twice as often as elsewhere.
  for (const topic of TROUBLE) {
    const all = total(topic)
    for (const c of counts.filter((x) => x.topic === topic && x.guests >= 3)) {
      const others = guests - c.conversations
      const rest = others ? (all - c.guests) / others : 0
      const here = c.guests / c.conversations
      if (here >= Math.max(0.1, rest * 2)) out.push({ kind: "fix", text: "{unit}: {n} of {of} guests wrote about {topic} in {d} days ({a}%, against {b}% elsewhere). Have it checked before the next arrival.", vars: { unit: c.unit, n: c.guests, of: c.conversations, topic, d: days, a: pct(here), b: pct(rest) }, weight: here * 100 + c.guests })
    }
  }
  const early = total("Early check-in")
  if (early / guests >= 0.1 && early >= 10) out.push({ kind: "earn", text: "{n} of {of} guests asked about early check-in in {d} days. A small fixed charge, when the unit was empty the night before, could be offered in the booking message.", vars: { n: early, of: guests, d: days }, weight: 60 })
  const late = total("Late check-out")
  if (late / guests >= 0.07 && late >= 8) out.push({ kind: "earn", text: "{n} of {of} guests asked about late check-out in {d} days. A paid late check-out, when nobody arrives that day, could be offered the evening before.", vars: { n: late, of: guests, d: days }, weight: 55 })
  const food = total("Food and delivery")
  if (food / guests >= 0.07 && food >= 8) out.push({ kind: "earn", text: "{n} of {of} guests asked about food in {d} days. A breakfast tie-up with a nearby kitchen could be tried.", vars: { n: food, of: guests, d: days }, weight: 40 })
  // Things people keep asking belong in the listing.
  const asked = [...new Set(counts.map((c) => c.topic))].filter((t) => ![OTHER, "Early check-in", "Late check-out", "Food and delivery", "Price and payment", "Cancellation", ...TROUBLE].includes(t))
    .map((t) => ({ t, n: total(t) })).filter((x) => x.n >= 10 && x.n / guests >= 0.1).sort((a, b) => b.n - a.n).slice(0, 3)
  for (const x of asked) out.push({ kind: "tell", text: "{n} of {of} guests asked about {topic} in {d} days. Put the answer in the listing and the booking message.", vars: { n: x.n, of: guests, topic: x.t, d: days }, weight: 30 + x.n / guests })
  return out.sort((a, b) => b.weight - a.weight).slice(0, 12)
}
