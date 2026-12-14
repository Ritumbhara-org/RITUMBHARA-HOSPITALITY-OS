// One place that answers "does this stay already have a ticket for this?", used by every path that could file the
// same matter twice. SERVER-ONLY. Call inside a transaction, after lockStayTickets.

import { lockKey, type Tx } from "@/lib/feedback/store"
import { EMERGENCY_SUBCATEGORY, SAFETY_SUBCATEGORY } from "./guest-visibility"
import { assessByRules, type SafetyCategory } from "@/lib/safety/detect"

export const FINISHED = ["RESOLVED", "VERIFIED", "CLOSED"]

export interface StayRef {
  reservationId: string | null
  guestId: string | null
  unitId: string | null
}

export interface OpenTicket {
  id: string
  status: string
  category: string
  subcategory: string | null
  priority: string
  description: string
}

/** Always the last lock taken, so it cannot deadlock with the phone, message or feedback locks. */
export async function lockStayTickets(tx: Tx, reservationId: string): Promise<void> {
  await lockKey(tx, "stay-ticket:" + reservationId)
}

const SELECT = { id: true, status: true, category: true, subcategory: true, priority: true, description: true } as const

/** The unfinished tickets this guest has for this room, newest first. */
export async function openStayTickets(db: Tx, stay: StayRef): Promise<OpenTicket[]> {
  if (!stay.guestId || !stay.unitId) return []
  return db.ticket.findMany({
    where: { guestId: stay.guestId, unitId: stay.unitId, status: { notIn: FINISHED } },
    select: SELECT,
    orderBy: { createdAt: "desc" },
  })
}

const sameKind = (a: string, b: string) => a === "OTHER" || b === "OTHER" || a === b

/**
 * For a new safety incident: an open ticket that is already about this. In order: the same kind of emergency from
 * an earlier incident of this number, then the stay's emergency report or complaint ticket. A different kind of
 * emergency gets its own ticket.
 */
export async function ticketToShare(db: Tx, stay: StayRef & { phone: string; propertyId: string }, category: SafetyCategory): Promise<OpenTicket | null> {
  if (stay.reservationId) await lockStayTickets(db, stay.reservationId)
  const earlier = await db.safetyIncident.findMany({
    where: { phone: stay.phone, propertyId: stay.propertyId, ticket: { status: { notIn: FINISHED } } },
    orderBy: { createdAt: "desc" },
    select: { category: true, ticket: { select: SELECT } },
  })
  const previous = earlier.find((i: { category: string }) => sameKind(i.category, category))
  if (previous) return previous.ticket
  for (const t of await openStayTickets(db, stay)) {
    if (t.subcategory === SAFETY_SUBCATEGORY) continue // another kind of emergency, matched above if not
    const emergency = t.subcategory === EMERGENCY_SUBCATEGORY && sameKind(assessByRules(t.description).category, category)
    if (emergency || t.category === "GUEST_COMPLAINT") return t
  }
  return null
}
