// Who may reopen a ticket from a chat. SERVER-ONLY apart from the pure rules.
//
// A ticket ID that arrives through a chat (typed by a person or returned by the model) proves nothing. A guest may
// reopen a finished ticket only if it is theirs AND was raised during the stay they are on now. Staff may reopen
// finished tickets at their own property. Internal complaint tickets are never reopened from a chat.

import { prisma } from "@/lib/prisma"
import { isInternalTicket } from "./guest-visibility"

export const FINISHED_STATUSES = ["RESOLVED", "VERIFIED", "CLOSED"] as const

const HOUR = 60 * 60 * 1000
const BEFORE_CHECKIN_MS = 24 * HOUR
const AFTER_CHECKOUT_MS = 48 * HOUR
const STAY_STATUSES = ["CONFIRMED", "CHECKED_IN", "CHECKED_OUT"]

interface Stay {
  guestId: string
  unitId: string
  propertyId: string
  status: string
  checkIn: Date
  checkOut: Date
}

interface TicketFacts {
  guestId: string | null
  unitId: string | null
  propertyId: string
  createdAt: Date
  status: string
  category: string
  subcategory?: string | null
  assignedToId?: string | null
}

export interface Sender {
  guests: { id: string; name: string }[] // every guest record with the sender's phone number
  staff: { id: string; propertyId: string; isActive: boolean }[] // every team member record with it
}

export type Refusal = "NO_SENDER" | "BAD_REFERENCE" | "NOT_FOUND" | "NOT_ALLOWED" | "AMBIGUOUS"

/** A full phone number in E.164. Anything else is not an identity. */
export function isSenderPhone(phone: string): boolean {
  return /^\+[1-9]\d{6,14}$/.test(phone)
}

export function isFinished(status: string): boolean {
  return (FINISHED_STATUSES as readonly string[]).includes(status)
}

export function isCurrentStay(stay: Stay, now: Date): boolean {
  return (
    STAY_STATUSES.includes(stay.status) &&
    now.getTime() >= stay.checkIn.getTime() - BEFORE_CHECKIN_MS &&
    now.getTime() <= stay.checkOut.getTime() + AFTER_CHECKOUT_MS
  )
}

/** Tickets carry no booking ID, so the link is: same guest, same room, raised while that booking was running. */
export function belongsToStay(ticket: TicketFacts, stay: Stay): boolean {
  return (
    ticket.guestId === stay.guestId &&
    ticket.unitId === stay.unitId &&
    ticket.propertyId === stay.propertyId &&
    ticket.createdAt.getTime() >= stay.checkIn.getTime() - BEFORE_CHECKIN_MS &&
    ticket.createdAt.getTime() <= stay.checkOut.getTime() + AFTER_CHECKOUT_MS
  )
}

const sameName = (name: string) => name.trim().toLowerCase().replace(/\s+/g, " ")

async function guestMayReopen(ticket: TicketFacts, guests: Sender["guests"], now: Date): Promise<Refusal | null> {
  if (!guests.length) return "NOT_ALLOWED"
  const stays: Stay[] = await prisma.reservation.findMany({ where: { guestId: { in: guests.map((g) => g.id) } } })
  const current = stays.filter((s) => isCurrentStay(s, now))
  // One number, current bookings under different names: we cannot tell who is writing.
  const names = new Set(current.map((s) => sameName(guests.find((g) => g.id === s.guestId)?.name ?? "")))
  if (names.size > 1) return "AMBIGUOUS"
  return current.some((s) => belongsToStay(ticket, s)) ? null : "NOT_ALLOWED"
}

/** Decides whether this sender may reopen the referenced ticket. It does not change anything. */
export async function checkReopen(reference: unknown, sender: Sender, now: Date = new Date()) {
  const refuse = (reason: Refusal) => ({ ok: false as const, reason })
  if (!sender.guests.length && !sender.staff.length) return refuse("NO_SENDER")
  if (typeof reference !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(reference)) return refuse("BAD_REFERENCE")
  const ticket = await prisma.ticket.findUnique({ where: { id: reference } })
  if (!ticket) return refuse("NOT_FOUND")
  if (isInternalTicket(ticket)) return refuse("NOT_ALLOWED")

  const staff = sender.staff.find((m) => m.isActive && (m.propertyId === ticket.propertyId || m.id === ticket.assignedToId))
  if (staff) return { ok: true as const, ticket, as: "STAFF" as const, actorId: staff.id }

  const refusal = await guestMayReopen(ticket, sender.guests, now)
  if (refusal) return refuse(refusal)
  return { ok: true as const, ticket, as: "GUEST" as const, actorId: ticket.guestId as string }
}

/** True when a write matched nothing because the ticket was no longer finished (a repeat or a parallel message). */
export function isAlreadyReopened(error: unknown): boolean {
  return (error as { code?: string } | null)?.code === "P2025"
}
