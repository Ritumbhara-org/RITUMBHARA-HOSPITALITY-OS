// What a guest may be told about their own booking before access details open: dates, status, address, directions and
// the standard rules. Only for a booking the number points to without doubt (see identity.ts).
// Deliberately absent: Wi-Fi, gate and door codes, and the free-text check-in and check-out guides, which can hold them.

import { EARLY_CHECKIN_FROM, LATE_CHECKOUT_UNTIL } from "@/lib/inbox/policies"
import type { GuestStay } from "./identity"
import { roomSecrets, withoutCredentials, withoutSecrets } from "./redact"

export const STANDARD_TIMES = "Check-in is from 1 PM and check-out is by 10 AM."

const day = (d: Date) => d.toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", year: "numeric" })

export function basicStayInfo(stay: GuestStay, guestName: string): string {
  const unit = stay.unit
  const property = unit.property
  const secrets = roomSecrets(unit)
  const mapsUrl = withoutSecrets(unit.googleMapsUrl || property.googleMapsUrl, secrets)
  const amenities = Array.isArray(unit.amenities)
    ? unit.amenities.filter((a): a is string => typeof a === "string" && !!withoutCredentials(a, secrets))
    : []

  return [
    `GUEST & BOOKING DETAILS:`,
    `- Guest Name: ${guestName}`,
    `- Reservation Status: ${stay.status}`,
    `- Dates: Check-in ${day(stay.checkIn)}, Check-out ${day(stay.checkOut)}`,
    `- Property: ${property.name} (${property.city})`,
    `- Address: ${withoutSecrets(property.address, secrets) || "Ask our team"}`,
    ...(mapsUrl ? [`- Google Maps Link: ${mapsUrl}`] : []),
    `- Assigned Unit: ${unit.name} (Floor: ${unit.floor || "N/A"}, Type: ${unit.type}, sleeps ${unit.capacity})`,
    ...(amenities.length ? [`- Amenities: ${amenities.join(", ")}`] : []),
    ``,
    `GENERAL INFORMATION:`,
    `- ${STANDARD_TIMES} Early check-in is possible any time after ${EARLY_CHECKIN_FROM}, and late check-out any time before ${LATE_CHECKOUT_UNTIL}.`,
    `- Photos of IDs for all guests are required.`,
    `- Quiet hours 10 PM to 8 AM. No smoking indoors. Only registered guests overnight.`,
  ].join("\n")
}

/** The answer to a request for access details before the booking's window opens. */
export function notYetReply(stay: GuestStay, items: string[]): string {
  const parts: string[] = []
  if (items.includes("WIFI") || items.includes("ENTRY")) {
    parts.push("Wi-Fi details are shared from 24 hours before check-in, and gate and door details from 2 hours before. If you need help sooner, please call 9503002629.")
  }
  if (items.includes("CHECKOUT")) parts.push(`Check-out is by 10 AM on ${day(stay.checkOut)}. Room instructions are shared during your stay.`)
  return parts.join("\n\n") || "What would you like to know about your booking?"
}
