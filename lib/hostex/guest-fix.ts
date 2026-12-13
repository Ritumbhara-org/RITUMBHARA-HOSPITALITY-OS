// Review and correct Hostex bookings attached to the wrong guest record. SERVER-ONLY; callers check the admin session.
//
// Reviewing changes nothing. A correction moves ONE booking to a NEW guest record built from what Hostex holds. It
// never moves a booking onto an existing record, so it cannot join two people together.

import { prisma } from "@/lib/prisma"
import { normalizePhoneNumber } from "@/lib/utils/phone"
import { getReservation, listReservations, type HostexReservation } from "./client"
import { auditGuestLinks, type SuspectLink } from "./guest-audit"

const bookingSelect = {
  id: true, hostexReservationCode: true, checkIn: true, status: true, guestId: true,
  guest: { select: { name: true, phone: true } },
} as const

export interface ReviewRow extends SuspectLink {
  os: { name: string; phone: string }
  hostex: { name: string; phone: string }
}

export async function loadGuestLinkReview(now: Date = new Date()): Promise<{ rows: ReviewRow[]; checked: number; unchecked: number }> {
  const bookings = await prisma.reservation.findMany({
    where: { hostexReservationCode: { not: null }, checkOut: { gte: now }, status: { not: "CANCELLED" } },
    select: bookingSelect,
    orderBy: { checkIn: "asc" },
  })
  const wanted = new Set(bookings.map((b) => b.hostexReservationCode))
  const found: HostexReservation[] = []
  for (let page = 0; wanted.size && page < 20; page++) {
    const batch = await listReservations({ order_by: "booked_at", offset: page * 100, limit: 100 })
    for (const r of batch) if (wanted.delete(r.reservation_code)) found.push(r)
    if (batch.length < 100) break
  }
  const { suspects, unchecked } = auditGuestLinks(bookings, found)
  const rows = suspects.map((s) => {
    const booking = bookings.find((b) => b.id === s.reservationId)!
    const source = found.find((r) => r.reservation_code === s.code)!
    return {
      ...s,
      os: { name: booking.guest.name, phone: booking.guest.phone },
      hostex: { name: (source.guest_name || "").trim(), phone: source.guest_phone || "" },
    }
  })
  return { rows, checked: bookings.length, unchecked }
}

export type FixResult = { ok: true } | { ok: false; reason: "not_found" | "no_longer_differs" | "no_name" | "changed" }

/** `seen` is what the admin was shown from Hostex ("name|phone"). If Hostex now says otherwise, nothing changes. */
export async function giveBookingItsOwnGuest(reservationId: string, actor = "admin", seen?: string): Promise<FixResult> {
  const booking = await prisma.reservation.findUnique({ where: { id: reservationId }, select: bookingSelect })
  if (!booking?.hostexReservationCode) return { ok: false, reason: "not_found" }
  // Read again from Hostex: the page the admin saw may be old.
  const source = await getReservation(booking.hostexReservationCode)
  if (!source || source.reservation_code !== booking.hostexReservationCode) return { ok: false, reason: "not_found" }
  if (!auditGuestLinks([booking], [source]).suspects.length) return { ok: false, reason: "no_longer_differs" }
  const name = (source.guest_name || "").trim()
  if (seen !== undefined && seen !== `${name}|${source.guest_phone || ""}`) return { ok: false, reason: "changed" }
  if (!name || name === "Hostex Guest") return { ok: false, reason: "no_name" }
  // No number from Hostex stays blank: keeping the old one would put this person's name on someone else's phone.
  const phone = source.guest_phone ? normalizePhoneNumber(source.guest_phone) : ""

  const done = await prisma.$transaction(async (tx) => {
    const guest = await tx.guest.create({ data: { name, phone } })
    const moved = await tx.reservation.updateMany({ where: { id: booking.id, guestId: booking.guestId }, data: { guestId: guest.id } })
    if (moved.count !== 1) throw new Changed()
    // Anything keyed to the old number for this booking must not carry over.
    await tx.feedbackRequest.deleteMany({ where: { reservationId: booking.id, status: "SCHEDULED", remindersSent: 0, lastSentAt: null } })
    await tx.feedbackRequest.updateMany({
      where: { reservationId: booking.id, status: { in: ["SCHEDULED", "AWAITING"] } },
      data: { status: "CANCELLED", statusReason: "Booking moved to the correct guest", nextSendAt: null },
    })
    await tx.bookingAccessCheck.deleteMany({ where: { reservationId: booking.id } })
    // Who moved what, kept with the change itself. Record ids only: no names or numbers.
    await tx.loyaltyAuditLog.create({
      data: { actor, action: "BOOKING_GUEST_CORRECTED", details: { reservationId: booking.id, fromGuestId: booking.guestId, toGuestId: guest.id } },
    })
    return true
  }).catch((error) => {
    if (error instanceof Changed) return false
    throw error
  })
  if (!done) return { ok: false, reason: "changed" }
  console.log("[Hostex Review] booking moved to its own guest record", booking.id)
  return { ok: true }
}

class Changed extends Error {}
