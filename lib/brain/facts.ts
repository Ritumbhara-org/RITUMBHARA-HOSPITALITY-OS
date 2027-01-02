// What a unit's brain knows. SERVER-ONLY.

import { prisma } from "@/lib/prisma"
import { EARLY_CHECKIN_FROM, LATE_CHECKOUT_UNTIL } from "@/lib/inbox/policies"
import { holdsCredential, roomSecrets, withoutCredentials, withoutSecrets } from "@/lib/guests/redact"
import type { Fact } from "./check"

export type Audience = "GUEST" | "STAFF"
export const BRAIN_UNIT = { include: { property: true } } as const
export type BrainUnit = NonNullable<Awaited<ReturnType<typeof loadUnit>>>
export const loadUnit = (id: string) => prisma.unit.findUnique({ where: { id }, ...BRAIN_UNIT })
type UnitForFacts = Pick<BrainUnit, "id" | "name" | "type" | "floor" | "capacity" | "amenities" | "googleMapsUrl" | "emergencyContacts" | "propertyId" | "wifiPassword" | "gateAccessCode" | "doorLockCode"> & { property: Pick<BrainUnit["property"], "name" | "address" | "city" | "googleMapsUrl" | "wifiPassword"> }

/** Already kept elsewhere in the OS, so it is read from there and never copied. */
export function recordFacts(unit: UnitForFacts, audience: Audience): Fact[] {
  const secrets = roomSecrets(unit)
  const maps = withoutSecrets(unit.googleMapsUrl || unit.property.googleMapsUrl, secrets)
  const address = withoutSecrets(unit.property.address, secrets)
  const amenities = Array.isArray(unit.amenities) ? unit.amenities.filter((a): a is string => typeof a === "string" && !!withoutCredentials(a, secrets)) : []
  const contacts = audience === "STAFF" ? withoutCredentials(unit.emergencyContacts, secrets) : ""
  const facts: (Fact | null)[] = [
    { id: "os-times", topic: "Check-in and check-out times", text: "Check-in is from 1 PM. Check-out is by 10 AM." },
    { id: "os-early", topic: "Early check-in", text: `Early check-in is possible any time after ${EARLY_CHECKIN_FROM}, not before.` },
    { id: "os-late", topic: "Late check-out", text: `Late check-out is possible any time before ${LATE_CHECKOUT_UNTIL}, not after.` },
    { id: "os-unit", topic: "Visitors and extra guests", text: `${unit.name} is a ${unit.type.toLowerCase()} on floor ${unit.floor}, at ${unit.property.name}, ${unit.property.city}. It sleeps ${unit.capacity}.` },
    address ? { id: "os-address", topic: "Location and directions", text: `Address: ${address}` } : null,
    maps ? { id: "os-map", topic: "Location and directions", text: `Google Maps: ${maps}` } : null,
    amenities.length ? { id: "os-amenities", topic: "Other", text: `Amenities: ${amenities.join(", ")}` } : null,
    contacts ? { id: "os-contacts", topic: "Other", text: `Contacts: ${contacts}` } : null,
  ]
  return facts.filter((f): f is Fact => f !== null)
}

const scopeOf = (unit: { id: string; propertyId: string }) => ({ OR: [{ unitId: unit.id }, { unitId: null, propertyId: unit.propertyId }, { unitId: null, propertyId: null }] })

/** Approved facts for this unit, its property and all units, closest first. Empty when none are approved or on any error. */
export async function approvedFacts(unit: { id: string; propertyId: string }, audience: Audience, secrets: string[] = []): Promise<Fact[]> {
  try {
    const rows = await prisma.brainFact.findMany({
      where: { status: "APPROVED", ...(audience === "GUEST" ? { audience: "GUEST" } : {}), ...scopeOf(unit) },
      select: { id: true, topic: true, text: true, unitId: true, propertyId: true },
      orderBy: { createdAt: "asc" },
    })
    const rank = (r: { unitId: string | null; propertyId: string | null }) => (r.unitId ? 0 : r.propertyId ? 1 : 2)
    const where = ["this unit", "this property", "all units"]
    return rows.sort((a, b) => rank(a) - rank(b)).filter((r) => !holdsCredential(r.text, secrets)).map((r) => ({ id: r.id, topic: r.topic, text: `(${where[rank(r)]}) ${r.text}` }))
  } catch (e) {
    console.error("[brain] facts:", (e as { code?: string } | null)?.code ?? (e as Error)?.name)
    return []
  }
}

/** Ready-made lines for the WhatsApp and booking page assistants. Empty until something is approved. */
export async function guestFactLines(unit: { id: string; propertyId: string } & Parameters<typeof roomSecrets>[0]): Promise<string> {
  const facts = await approvedFacts(unit, "GUEST", roomSecrets(unit))
  return facts.length ? `\nFACTS CONFIRMED BY OUR TEAM (a fact for this unit wins over one for the property or all units):\n${facts.map((f) => `- [${f.topic}] ${f.text}`).join("\n")}` : ""
}

/**
 * For a team member's WhatsApp question that names a unit of their own property ("1210 ka next check-in kab hai?").
 * Null when no single unit is meant.
 */
export async function staffFactLines(propertyId: string, message: string): Promise<string | null> {
  try {
    const units = await prisma.unit.findMany({ where: { propertyId }, include: { property: true } })
    const number = (name: string) => name.match(/\d+/)?.[0]
    const named = units.filter((u) => { const n = number(u.name); return n && new RegExp(`(?<!\\d)${n}(?!\\d)`).test(message) })
    const unit = named.length === 1 ? named[0] : units.length === 1 ? units[0] : null
    if (!unit) return null
    const facts = [...(await approvedFacts(unit, "STAFF", roomSecrets(unit))), ...recordFacts(unit, "STAFF"), ...(await liveFacts(unit.id))]
    return `\nWHAT THE OS KNOWS ABOUT ${unit.name} (answer only from this, never guess):\n${facts.map((f) => `- ${f.text}`).join("\n")}`
  } catch (e) {
    console.error("[brain] staff facts:", (e as Error)?.name)
    return null
  }
}

/** What is happening at the unit now, for staff. No guest names or numbers. */
export async function liveFacts(unitId: string, now = new Date()): Promise<Fact[]> {
  const day = (d: Date) => d.toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short" })
  const [stays, tickets, cleaning] = await Promise.all([
    prisma.reservation.findMany({ where: { unitId, checkOut: { gt: now }, status: { notIn: ["CANCELLED", "NO_SHOW", "PENDING"] } }, orderBy: { checkIn: "asc" }, take: 3, select: { checkIn: true, checkOut: true, status: true } }),
    prisma.ticket.findMany({ where: { unitId, status: { notIn: ["RESOLVED", "CLOSED"] } }, orderBy: { createdAt: "desc" }, take: 5, select: { category: true, createdAt: true } }),
    prisma.housekeepingTask.findFirst({ where: { unitId, status: { not: "COMPLETED" } }, orderBy: { createdAt: "desc" }, select: { dueAt: true } }),
  ])
  const current = stays.find((s) => s.checkIn <= now)
  const next = stays.find((s) => s.checkIn > now)
  return [
    { id: "live-stay", topic: "Check-in and check-out times", text: current ? `Booked now until ${day(current.checkOut)}.` : "No booking covers this moment." },
    { id: "live-next", topic: "Check-in and check-out times", text: next ? `Next check-in: ${day(next.checkIn)}, until ${day(next.checkOut)}.` : "No later booking yet." },
    { id: "live-tickets", topic: "Other", text: tickets.length ? `Open tickets: ${tickets.map((t) => `${t.category.replace(/_/g, " ").toLowerCase()} since ${day(t.createdAt)}`).join("; ")}.` : "No open tickets." },
    { id: "live-cleaning", topic: "Cleaning and towels", text: cleaning ? `A cleaning task is not marked done${cleaning.dueAt ? `, due ${day(cleaning.dueAt)}` : ""}.` : "No cleaning task is pending." },
  ]
}
