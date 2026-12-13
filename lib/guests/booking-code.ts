// The booking reference a guest quotes before gate or door codes are sent. SERVER-ONLY.
//
// Two kinds are accepted: the OS reference (derived from the booking with a server secret, shown to staff on the
// Reservations screen) and, for Hostex bookings, the channel's reservation code. Nothing is stored for the OS
// reference. It is deliberately not shown in the guest portal or any automatic message: those prove only that
// someone holds the phone, which the chat already shows.

import { createHmac } from "node:crypto"

type Env = Record<string, string | undefined>

// No 0/O, 1/I/L: staff read these out.
const ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"

export function bookingCode(reservationId: string, env: Env = process.env): string | null {
  const secret = env.BOOKING_CODE_SECRET || env.ADMIN_SESSION_SECRET || ""
  if (secret.length < 32) return null
  const digest = createHmac("sha256", secret).update("booking-code:" + reservationId).digest()
  return "RB-" + Array.from(digest.subarray(0, 8), (b) => ALPHABET[b % ALPHABET.length]).join("")
}

const clean = (value: string) => value.toUpperCase().replace(/[^A-Z0-9]/g, "")

/** What a message offers as a reference, without the words around it. */
export function referenceText(message: string): string {
  return message
    .trim()
    .replace(/^(my\s+|the\s+)?(booking\s+|confirmation\s+)?(reference|ref|code|confirmation)\b(\s*(no\.?|number|code))?\s*(is\b)?\s*[:#=-]?\s*/i, "")
    .replace(/[.!]+$/, "")
}

export function referenceMatches(booking: { id: string; hostexReservationCode: string | null }, message: string): boolean {
  const given = clean(referenceText(message))
  if (given.length < 6) return false
  const accepted = [bookingCode(booking.id)]
  const channel = booking.hostexReservationCode
  // The whole code as Hostex sends it. Which part of it an Airbnb or Booking.com guest sees has not been confirmed
  // against a real booking, so no part is accepted on its own.
  if (channel) accepted.push(channel)
  return accepted.some((code) => !!code && clean(code).length >= 6 && clean(code) === given)
}

/** A short single word with a digit, or an RB- reference: worth counting as a try when it is wrong. */
export function looksLikeReference(message: string): boolean {
  const t = referenceText(message).replace(/^#/, "")
  return /^RB-?[A-Z0-9]{8}$/i.test(t) || (/^[A-Z0-9-]{6,40}$/i.test(t) && /\d/.test(t))
}
