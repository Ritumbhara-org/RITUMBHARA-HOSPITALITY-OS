// Pure rules: India time, checkout time, phone numbers and who is eligible. No database, no network.

import { normalizePhoneNumber } from "@/lib/utils/phone"

export const HOUR = 60 * 60 * 1000
export const DAY = 24 * HOUR
const IST_OFFSET = 5.5 * HOUR

export const SEND_FROM_HOUR = 10 // 10:00 IST
export const SEND_UNTIL_HOUR = 20 // up to 19:59 IST
export const MAX_REMINDERS = 2
export const CHECKIN_GRACE_MS = 2 * HOUR // a stay still marked checked in gets this long after its checkout time
export const MAX_CHECKOUT_AGE_MS = 3 * DAY // older checkouts are never messaged
export const REQUEST_LIFETIME_MS = 14 * DAY // after this, buttons and replies no longer belong to the request

export function inSendWindow(at: Date): boolean {
  const h = new Date(at.getTime() + IST_OFFSET).getUTCHours()
  return h >= SEND_FROM_HOUR && h < SEND_UNTIL_HOUR
}

/** `at` itself when it is inside sending hours, otherwise the next 10:00 IST. */
export function nextSendTime(at: Date): Date {
  if (inSendWindow(at)) return at
  const ist = new Date(at.getTime() + IST_OFFSET)
  const dayOffset = ist.getUTCHours() >= SEND_UNTIL_HOUR ? 1 : 0
  return new Date(Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate() + dayOffset, SEND_FROM_HOUR) - IST_OFFSET)
}

/** Manual bookings store a bare date (00:00Z). For those, checkout is taken as 12:00 IST that day. */
export function checkoutTime(checkOut: Date): Date {
  const dateOnly = checkOut.getUTCHours() === 0 && checkOut.getUTCMinutes() === 0 && checkOut.getUTCSeconds() === 0
  return dateOnly ? new Date(checkOut.getTime() + 6.5 * HOUR) : checkOut
}

/** E.164 form of a guest's number, or null when it cannot be a real WhatsApp number. */
export function feedbackPhone(raw: string | null | undefined): string | null {
  const phone = normalizePhoneNumber((raw || "").replace(/^whatsapp:/i, ""))
  if (!/^\+[1-9]\d{7,14}$/.test(phone)) return null
  if (phone.startsWith("+91") && !/^\+91[6-9]\d{9}$/.test(phone)) return null
  return phone
}

export type Eligibility = { ok: true } | { ok: false; reason: "status" | "not_checked_out" | "before_start" | "too_old" }

export function checkoutEligibility(
  reservation: { status: string; checkOut: Date; updatedAt: Date },
  startAt: Date,
  now: Date,
): Eligibility {
  if (reservation.status !== "CHECKED_OUT" && reservation.status !== "CHECKED_IN") return { ok: false, reason: "status" }
  let leftAt = checkoutTime(reservation.checkOut)
  if (reservation.status === "CHECKED_IN") {
    if (leftAt.getTime() + CHECKIN_GRACE_MS > now.getTime()) return { ok: false, reason: "not_checked_out" }
  } else if (leftAt > now) {
    // Marked checked out early: they left when the booking was updated.
    leftAt = reservation.updatedAt < now ? reservation.updatedAt : now
  }
  if (leftAt < startAt) return { ok: false, reason: "before_start" }
  if (now.getTime() - leftAt.getTime() > MAX_CHECKOUT_AGE_MS) return { ok: false, reason: "too_old" }
  return { ok: true }
}
