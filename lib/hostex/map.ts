// Pure mapping from Hostex data to the OS's shapes. No database or network here (unit-tested).

import type { InboxChannelId } from "@/lib/inbox/channels"
import type { HostexReservation } from "./client"

/** Hostex reservation status -> OS status. null = not a real booking yet (awaiting acceptance/payment): skip it. */
export function mapHostexStatus(status: string | null | undefined): "CONFIRMED" | "CANCELLED" | null {
  switch (String(status || "").toLowerCase()) {
    case "accepted":
      return "CONFIRMED"
    case "cancelled":
    case "denied":
    case "timeout":
      return "CANCELLED"
    default:
      return null // wait_accept, wait_pay, unknown
  }
}

/** Hostex channel_type -> Inbox channel. Anything not listed (Hostex Direct, VRBO, Trip.com...) is HOSTEX. */
export function mapHostexChannel(channelType: string | null | undefined): InboxChannelId {
  const c = String(channelType || "").toLowerCase().replace(/[^a-z0-9]/g, "")
  if (c.includes("airbnb")) return "AIRBNB"
  if (c.includes("booking") && !c.includes("bookingsite")) return "BOOKING_COM"
  if (c.includes("agoda")) return "AGODA"
  if (c.includes("expedia")) return "EXPEDIA"
  if (c.includes("makemytrip") || c.includes("goibibo") || c.includes("mmt")) return "MAKEMYTRIP"
  return "HOSTEX"
}

const LABELS: Record<string, string> = {
  airbnb: "Airbnb",
  "booking.com": "Booking.com",
  agoda: "Agoda",
  expedia: "Expedia",
  vrbo: "VRBO",
  hostex_direct: "Hostex Direct",
  bookingsite: "Hostex Direct",
}

/** Human source name stored in Reservation.sourceDetail. "Hostex Direct" counts as a DIRECT booking for loyalty. */
export function hostexSourceName(r: Pick<HostexReservation, "channel_type" | "custom_channel">): string {
  if (r.custom_channel?.name) return String(r.custom_channel.name).slice(0, 80)
  const key = String(r.channel_type || "").toLowerCase()
  return LABELS[key] ?? (key ? key.replace(/_/g, " ").replace(/\b\w/g, (m) => m.toUpperCase()) : "Hostex")
}

/** "YYYY-MM-DD" + "HH:MM" in IST -> Date. The UTC calendar date stays the same for times after 05:30 IST. */
export function istDateTime(date: string, time: string): Date {
  const d = String(date).slice(0, 10)
  const t = /^\d{2}:\d{2}$/.test(time) ? time : "12:00"
  return new Date(`${d}T${t}:00+05:30`)
}

function num(v: unknown): number | null {
  if (typeof v === "number" && Number.isFinite(v)) return v
  if (v && typeof v === "object" && "amount" in (v as any)) return num((v as any).amount)
  const n = parseFloat(String(v ?? ""))
  return Number.isFinite(n) ? n : null
}

/** Booking total, amount paid and tax, from whichever of Hostex's payment/rates blocks is present. */
export function hostexAmounts(r: Pick<HostexReservation, "payment" | "rates">): { total: number; paid: number | null; tax: number; paymentStatus: string | null } {
  const total = num(r.payment?.total_amount) ?? num(r.rates?.total_rate) ?? 0
  const paid = num(r.payment?.received_amount)
  const tax = num(r.rates?.tax) ?? 0
  return {
    total: Math.round(total * 100) / 100,
    paid: paid === null ? null : Math.round(paid * 100) / 100,
    tax: Math.max(0, Math.round(tax * 100) / 100),
    paymentStatus: r.payment?.status ? String(r.payment.status).slice(0, 40) : null,
  }
}

/**
 * What the host keeps for one stay: the rate minus the channel's commission, as Hostex reports them. Payment-gateway
 * fees and tax withheld by a channel are not in Hostex, so the bank credit can be lower. An OTA with no commission
 * reported is "not known", never "free".
 */
export function hostexPayout(r: Pick<HostexReservation, "rates" | "payment" | "channel_type" | "custom_channel">): { total: number | null; commission: number | null; net: number | null } {
  const total = num(r.rates?.rate) ?? num(r.rates?.total_rate) ?? num(r.payment?.total_amount)
  const reported = num(r.rates?.commission) ?? num(r.rates?.total_commission)
  const direct = Boolean(r.custom_channel) || ["hostex_direct", "booking_site", "bookingsite"].includes(String(r.channel_type || "").toLowerCase())
  const commission = reported ? Math.abs(reported) : direct ? 0 : null
  return { total, commission, net: total === null || commission === null ? null : Math.round((total - commission) * 100) / 100 }
}

/** "HH:MM" from Hostex's { hour, minute }, or null when the guest gave no time. */
export function hostexTime(v: unknown): string | null {
  const t = v as { hour?: unknown; minute?: unknown } | null
  const h = Number(t?.hour ?? NaN)
  const m = Number(t?.minute ?? 0)
  return Number.isInteger(h) && h >= 0 && h < 24 && Number.isInteger(m) && m >= 0 && m < 60 ? `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}` : null
}

/** Notes shown on the booking: OTA remarks plus the Hostex codes, so the inbox email matcher can find it too. */
export function hostexNotes(r: Pick<HostexReservation, "reservation_code" | "channel_id" | "remarks" | "channel_remarks" | "number_of_guests">): string {
  const lines = [
    `Hostex: ${r.reservation_code}`,
    r.channel_id ? `Channel ref: ${r.channel_id}` : "",
    r.number_of_guests ? `Guests: ${r.number_of_guests}` : "",
    r.channel_remarks ? `Guest note: ${r.channel_remarks}` : "",
    r.remarks ? `Remarks: ${r.remarks}` : "",
  ]
  return lines.filter(Boolean).join("\n").slice(0, 2000)
}

/** YYYY-MM-DD in IST for a Date. */
export function istDay(d: Date): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit" }).format(d)
}
