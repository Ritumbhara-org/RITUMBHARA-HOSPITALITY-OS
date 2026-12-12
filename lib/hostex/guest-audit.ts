// Finds Hostex bookings whose linked guest record does not look like the person Hostex says booked. The sync used to
// attach a booking to any guest with the same phone or email. Read-only: it compares and reports, and changes nothing.

import { normalizePhoneNumber } from "@/lib/utils/phone"
import type { HostexReservation } from "./client"

export const sameName = (name: string) => name.trim().toLowerCase().replace(/\s+/g, " ")

export interface LinkedBooking {
  id: string
  hostexReservationCode: string | null
  checkIn: Date
  status: string
  guest: { name: string; phone: string }
}

export interface SuspectLink {
  reservationId: string
  code: string
  checkIn: string
  status: string
  /** NAME: a different name. PHONE: the guest record holds another number, so messages go to that one. */
  reasons: ("NAME" | "PHONE")[]
}

export function auditGuestLinks(bookings: LinkedBooking[], hostex: HostexReservation[]): { suspects: SuspectLink[]; unchecked: number } {
  const byCode = new Map(hostex.map((r) => [r.reservation_code, r]))
  const suspects: SuspectLink[] = []
  let unchecked = 0

  for (const b of bookings) {
    const r = b.hostexReservationCode ? byCode.get(b.hostexReservationCode) : undefined
    if (!r) {
      unchecked++
      continue
    }
    const name = (r.guest_name || "").trim()
    const phone = r.guest_phone ? normalizePhoneNumber(r.guest_phone) : ""
    const reasons: SuspectLink["reasons"] = []
    if (name && name !== "Hostex Guest" && sameName(name) !== sameName(b.guest.name)) reasons.push("NAME")
    if (phone && phone !== normalizePhoneNumber(b.guest.phone || "")) reasons.push("PHONE")
    if (reasons.length) {
      suspects.push({ reservationId: b.id, code: b.hostexReservationCode!, checkIn: b.checkIn.toISOString().slice(0, 10), status: b.status, reasons })
    }
  }
  return { suspects, unchecked }
}
