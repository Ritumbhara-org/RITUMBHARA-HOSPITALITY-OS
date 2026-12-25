// Invented bookings, so the comparison page can be looked at on a Vercel preview before any real data is connected.
// Never contacts Hostex or a database. Only on a preview, and only while neither real setting is there.

import { calendarDays } from "./days"
import type { CompareInput } from "./compare"
import type { HostexReservation } from "@/lib/hostex/client"
import type { OsBooking } from "./os-readonly"

type Env = Record<string, string | undefined>
export const inventedDataOnly = (env: Env = process.env) => env.VERCEL_ENV === "preview" && !(env.HOSTEX_READONLY_TOKEN || "").trim() && !(env.RECONCILE_DATABASE_URL || "").trim()

const UNITS = ["Sample Studio 1", "Sample Studio 2", "Sample Studio 3", "Sample Villa", "Sample Loft (blocked)"]

export function inventedInput(now: Date): CompareInput {
  const [today, last] = calendarDays(now, 90)
  const day = (n: number) => new Date(Date.parse(today + "T00:00:00Z") + n * 86_400_000).toISOString().slice(0, 10)
  const stay = (n: number, property: number, from: number, to: number, o: Partial<HostexReservation> = {}): HostexReservation => ({
    reservation_code: "SAMPLE-A" + String(n).padStart(3, "0"), stay_code: "SAMPLE-A" + String(n).padStart(3, "0"), property_id: property, channel_id: "", channel_type: "airbnb", listing_id: "",
    check_in_date: day(from), check_out_date: day(to), number_of_guests: 2, status: "accepted", booked_at: "", created_at: "",
    guest_name: "Sample Guest " + n, guest_phone: null, payment: { total_amount: 3000 + n, received_amount: 3000 + n, status: "received" }, ...o,
  })
  // The same booking as the OS would hold it, before `o` makes it differ.
  const saved = (r: HostexReservation, o: Partial<OsBooking> = {}): OsBooking => ({
    id: "sample-" + r.reservation_code.slice(-4), hostexReservationCode: r.reservation_code, unitId: "sample-unit-" + r.property_id, guestId: "sample-guest-" + r.reservation_code.slice(-4),
    checkIn: new Date(r.check_in_date + "T14:00:00+05:30"), checkOut: new Date(r.check_out_date + "T11:00:00+05:30"), status: "CONFIRMED", source: "OTA", sourceDetail: "Airbnb",
    totalAmount: r.payment?.total_amount ?? 0, paidAmount: r.payment?.received_amount ?? null, bookingNotes: `Guests: ${r.number_of_guests}`, guest: { name: r.guest_name ?? "", phone: "" }, ...o,
  })
  const direct = { channel_type: "custom", custom_channel: { id: 1, name: "Direct" } }

  const same = [stay(1, 1, 0, 2), stay(2, 2, 1, 4), stay(3, 3, 3, 5), stay(4, 4, 6, 9)]
  const extended = stay(5, 1, 4, 8)
  const label = stay(6, 2, 7, 9, direct)
  const cancelled = stay(7, 3, 10, 12, { status: "cancelled", payment: null })
  const missing = [stay(8, 4, 14, 16), stay(9, 2, 20, 21, { channel_type: "agoda" })]
  const rooms = [stay(10, 1, 25, 27, { stay_code: "SAMPLE-A010_1" }), stay(10, 2, 25, 27, { stay_code: "SAMPLE-A010_2" })]
  const past = [stay(11, 1, -6, -4), stay(12, 1, -3, -1), stay(13, 4, -2, -1)]
  const old = stay(14, 3, -40, -38)
  const shared = [stay(15, 1, -30, -28), stay(16, 2, -30, -28), stay(17, 3, -30, -28)]
  const unlinked = stay(18, 99, 5, 6)
  const stays = [...same, extended, label, cancelled, ...missing, ...rooms, ...past, old, ...shared, unlinked, stay(19, 2, -9, -8, { status: "cancelled", payment: null })]

  const bookings = [
    ...same.map((r) => saved(r)),
    saved(extended, { checkOut: new Date(day(6) + "T11:00:00+05:30"), totalAmount: 2000, bookingNotes: null }),
    saved(label, { sourceDetail: "Direct" }),
    saved(cancelled),
    saved(rooms[0]),
    ...past.map((r) => saved(r, { status: "CHECKED_IN" })),
    saved(old, { id: "sample-old01", hostexReservationCode: null, status: "CHECKED_OUT" }),
    saved(stay(20, 4, -50, -48), { id: "sample-old02", hostexReservationCode: null, status: "CHECKED_OUT", guest: { name: "Sample Other", phone: "" } }),
    ...shared.map((r) => saved(r, { status: "CHECKED_OUT", guestId: "sample-guest-shared", guest: { name: "Sample Shared", phone: "" } })),
    saved(stay(21, 3, 30, 32)),
  ]
  const booked = (property: number, night: string) => stays.some((r) => r.status === "accepted" && Number(r.property_id) === property && r.check_in_date <= night && r.check_out_date > night)
  const nightList = Array.from({ length: 90 }, (_, i) => day(i)).filter((d) => d <= last)
  return {
    stays, now, from: day(-60), os: { units: UNITS.map((name, i) => ({ id: "sample-unit-" + (i + 1), name, hostexPropertyId: i + 1 })), bookings },
    properties: [1, 2, 3, 4, 5, 99].map((id) => ({ id })),
    nights: [1, 2, 3, 4, 5].map((id) => ({ id, availabilities: nightList.map((date) => ({ date, available: id !== 5 && !booked(id, date) })) })),
  }
}
