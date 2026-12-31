// The rules an answer must pass before anyone sees it. PURE. The model writes the words; it is never trusted with facts.

import { holdsCredential } from "@/lib/guests/redact"

export interface Fact { id: string; topic: string; text: string }
export interface Draft { known: boolean; factIds: string[]; reply: string }
export type Verdict = { ok: true } | { ok: false; why: "not_known" | "no_source" | "bad_source" | "new_number" | "contact" | "credential" | "empty" }

const DEVANAGARI = "०१२३४५६७८९"
const plain = (s: string) => s.replace(/[०-९]/g, (d) => String(DEVANAGARI.indexOf(d)))
/** 1,500 is 1500; 10:00 is 10 and 00 (a lone 00 is dropped); 24/7 is 24 and 7. */
export function numbersIn(text: string): string[] {
  return (plain(text).replace(/(\d),(?=\d{2,3}\b)/g, "$1").match(/\d+/g) ?? []).map((n) => n.replace(/^0+(?=\d)/, "")).filter((n) => n !== "0")
}
const linkOrContact = /https?:\/\/|www\.|\S+@\S+\.\S+|\+?\d[\d\s-]{8,}\d/gi

/**
 * `given` is everything the model was allowed to repeat besides the facts it names: the booking and the guest's own words.
 * Numbers are the test that matters most: a wrong time, price, distance or floor is how an assistant misleads people.
 */
export function checkDraft(draft: Draft, facts: Fact[], given: string, secrets: string[] = []): Verdict {
  if (!draft.known) return { ok: false, why: "not_known" }
  const reply = draft.reply.trim()
  if (!reply) return { ok: false, why: "empty" }
  if (!draft.factIds.length) return { ok: false, why: "no_source" }
  const used = draft.factIds.map((id) => facts.find((f) => f.id === id))
  if (used.some((f) => !f)) return { ok: false, why: "bad_source" }
  if (holdsCredential(reply, secrets)) return { ok: false, why: "credential" }
  const source = used.map((f) => f!.text).join("\n")
  if ((reply.match(linkOrContact) ?? []).some((c) => !source.includes(c.trim().replace(/[.,)]+$/, "")))) return { ok: false, why: "contact" }
  const allowed = new Set([...numbersIn(source), ...numbersIn(given)])
  if (numbersIn(reply).some((n) => !allowed.has(n))) return { ok: false, why: "new_number" }
  return { ok: true }
}

/** For the log and for learning: no phone numbers, emails, links, booking codes or credentials. */
export function scrub(text: string, names: string[] = []): string {
  let out = text.replace(linkOrContact, "[contact]").replace(/\bHM[A-Z0-9]{8}\b/g, "[booking]")
  for (const n of names.flatMap((x) => x.split(/\s+/)).filter((x) => x.length > 2)) out = out.replace(new RegExp(`\\b${n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "gi"), "[name]")
  return out.split("\n").map((l) => (holdsCredential(l) ? "[hidden]" : l)).join("\n").slice(0, 1000)
}
