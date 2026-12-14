// Which booking may a phone number see? SERVER-ONLY apart from the pure rules.
//
// A phone number can sit on several guest records (duplicates, family members, agents, recycled numbers), so one
// record is never picked on its own. Property and access details are released only when the number's current
// bookings all carry the same guest name and the same room. Anything else is for staff to sort out.

import { prisma } from "@/lib/prisma"
import { checkoutTime } from "@/lib/feedback/rules"
import { normalizePhoneNumber } from "@/lib/utils/phone"

const HOUR = 60 * 60 * 1000
/** Booking details and Wi-Fi open this long before check-in. */
const DETAILS_BEFORE_MS = 24 * HOUR
/** Gate and door codes open later: until then the room may still be someone else's. */
const ENTRY_BEFORE_MS = 2 * HOUR
const OPEN_STATUSES = ["CONFIRMED", "CHECKED_IN"]

export interface StayTimes {
  status: string
  checkIn: Date
  checkOut: Date
}

/** Manual bookings store a bare date (00:00Z). For those, check-in is taken as 13:00 IST that day. */
function checkinTime(checkIn: Date): Date {
  const dateOnly = checkIn.getUTCHours() === 0 && checkIn.getUTCMinutes() === 0 && checkIn.getUTCSeconds() === 0
  return dateOnly ? new Date(checkIn.getTime() + 7.5 * HOUR) : checkIn
}

/** The booking is confirmed, not over, and check-in is at most a day away. */
export function isActiveStay(stay: StayTimes, now: Date): boolean {
  return (
    OPEN_STATUSES.includes(stay.status) &&
    now.getTime() >= checkinTime(stay.checkIn).getTime() - DETAILS_BEFORE_MS &&
    now.getTime() <= checkoutTime(stay.checkOut).getTime()
  )
}

/** Gate and door codes: the guest is checked in, or check-in is within two hours. */
export function isEntryOpen(stay: StayTimes, now: Date): boolean {
  return (
    isActiveStay(stay, now) &&
    (stay.status === "CHECKED_IN" || now.getTime() >= checkinTime(stay.checkIn).getTime() - ENTRY_BEFORE_MS)
  )
}

const normalizeName = (name: string) => name.trim().toLowerCase().replace(/\s+/g, " ")

const stayInclude = { guest: { select: { id: true, name: true } }, unit: { include: { property: true } } } as const
const findStays = (guestIds: string[]) =>
  prisma.reservation.findMany({
    where: { guestId: { in: guestIds }, status: { in: OPEN_STATUSES } },
    include: stayInclude,
    orderBy: { checkIn: "asc" },
  })
export type GuestStay = Awaited<ReturnType<typeof findStays>>[number]

export type GuestIdentity =
  | { kind: "UNKNOWN" }
  /** One guest name, one room, active now. `stay` may be used for disclosure. */
  | { kind: "VERIFIED"; guestName: string; stay: GuestStay; filing: GuestStay; candidates: GuestStay[] }
  /**
   * Nothing may be disclosed. `filing` is a booking a new request can safely be logged against (never used to
   * answer the guest). `candidates` are the bookings staff need to look at.
   */
  | { kind: "UNVERIFIED"; reason: "NO_ACTIVE_STAY" | "AMBIGUOUS"; guestName: string | null; filing: GuestStay | null; candidates: GuestStay[] }

const oneNameOneRoom = (stays: GuestStay[]) =>
  new Set(stays.map((s) => normalizeName(s.guest.name))).size === 1 && new Set(stays.map((s) => s.unitId)).size === 1

export async function resolveGuestIdentity(senderPhone: string, now: Date = new Date()): Promise<GuestIdentity> {
  const all = await prisma.guest.findMany({ select: { id: true, name: true, phone: true } })
  const records = all.filter((g) => g.phone && normalizePhoneNumber(g.phone) === senderPhone)
  if (!records.length) return { kind: "UNKNOWN" }

  // A name is used in replies only when every record with this number agrees on it.
  const names = new Set(records.map((g) => normalizeName(g.name)))
  const guestName = names.size === 1 ? records[0].name : null

  const open = (await findStays(records.map((g) => g.id))).filter((s) => checkoutTime(s.checkOut).getTime() >= now.getTime())
  const active = open.filter((s) => isActiveStay(s, now))

  if (active.length) {
    if (!oneNameOneRoom(active)) return { kind: "UNVERIFIED", reason: "AMBIGUOUS", guestName: null, filing: null, candidates: active }
    // Back-to-back bookings of the same room by the same guest: the one already running. Never just the first:
    // with two running, or two that have not started, staff decide.
    const running = active.filter((s) => checkinTime(s.checkIn) <= now)
    const stay = running.length === 1 ? running[0] : active.length === 1 ? active[0] : null
    if (!stay) return { kind: "UNVERIFIED", reason: "AMBIGUOUS", guestName: null, filing: null, candidates: active }
    return { kind: "VERIFIED", guestName: stay.guest.name, stay, filing: stay, candidates: active }
  }

  // Several upcoming bookings: none is picked, even for the same guest and room.
  if (open.length > 1) return { kind: "UNVERIFIED", reason: "AMBIGUOUS", guestName: null, filing: null, candidates: open }
  return { kind: "UNVERIFIED", reason: "NO_ACTIVE_STAY", guestName, filing: open[0] ?? null, candidates: open }
}
