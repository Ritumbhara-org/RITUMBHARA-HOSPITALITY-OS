// Everything the calendar shows about one booking. SERVER-ONLY. Read-only.
// Commission and guest count are not stored in the OS, so they are read live from Hostex when the booking is opened.
// Door codes and ID documents that Hostex also returns are never passed on.

import { prisma } from "@/lib/prisma"
import { hostexConfigured, listReservations, type HostexReservation } from "@/lib/hostex/client"
import { calendarEditEnabled } from "@/lib/hostex/calendar-edit"
import { nightsBetween, stayNights } from "@/lib/hostex/calendar-plan"
import { hostexPayout, hostexSourceName, hostexTime, istDay } from "@/lib/hostex/map"
import { normalizePhoneNumber } from "@/lib/utils/phone"

export interface BookingDetails {
  guest: { id: string | null; name: string; phone: string | null; email: string | null }
  unit: string
  property: string
  channel: string
  reference: string | null
  status: string
  checkIn: string // ISO time
  checkOut: string
  arrival: string | null // "HH:MM" the guest gave
  departure: string | null
  nights: number
  guests: number | null
  adults: number | null
  children: number | null
  bookedOn: string | null
  money: { total: number | null; commission: number | null; net: number | null; received: number | null; balance: number | null }
  currency: string
  notes: string | null
  /** live = read from Hostex now; os = made in the OS; unavailable = Hostex didn't answer, so some fields are missing. */
  source: "live" | "os" | "unavailable"
  href: string
  /** Made in the OS and not in Hostex yet: can be sent there. */
  canSend: boolean
}

const positive = (n: unknown) => (typeof n === "number" && Number.isFinite(n) && n > 0 ? n : null)
const nightCount = (checkIn: Date, checkOut: Date) => {
  const n = stayNights({ checkIn, checkOut })
  return n ? nightsBetween(n.first, n.last).length : 0
}

async function readHostex(code: string, hostexPropertyId: number | null, checkIn: Date): Promise<HostexReservation | null> {
  if (!hostexConfigured()) return null
  try {
    // One code covers every room of an order: take the stay for this unit.
    const stays = await listReservations({ reservation_code: code })
    return stays.find((r) => Number(r.property_id) === hostexPropertyId && r.check_in_date === istDay(checkIn)) ?? stays.find((r) => Number(r.property_id) === hostexPropertyId) ?? null
  } catch (e) {
    console.error("[booking-details]", e instanceof Error ? e.message : e)
    return null
  }
}

export async function bookingDetails(id: string): Promise<BookingDetails | null> {
  const b = await prisma.reservation.findUnique({
    where: { id },
    include: { guest: { select: { id: true, name: true, phone: true, email: true } }, unit: { select: { name: true, hostexPropertyId: true } }, property: { select: { name: true } } },
  })
  if (!b) return null
  const r = b.hostexReservationCode ? await readHostex(b.hostexReservationCode, b.unit.hostexPropertyId, b.checkIn) : null
  const direct = !b.hostexReservationCode && b.source.toUpperCase() !== "OTA"
  const received = r?.payment?.received_amount ?? b.paidAmount
  return {
    guest: {
      id: b.guest.id, name: b.guest.name,
      phone: normalizePhoneNumber(r?.guest_phone) || b.guest.phone || null,
      email: r?.guest_email || b.guest.email || null,
    },
    unit: b.unit.name, property: b.property.name,
    channel: r ? hostexSourceName(r) : b.sourceDetail || b.source,
    reference: r?.channel_id || b.hostexReservationCode,
    status: b.status,
    checkIn: b.checkIn.toISOString(), checkOut: b.checkOut.toISOString(),
    arrival: hostexTime(r?.check_in_details?.arrival_at), departure: hostexTime(r?.check_in_details?.departure_at),
    nights: nightCount(b.checkIn, b.checkOut),
    guests: positive(r?.number_of_guests), adults: positive(r?.number_of_adults), children: positive(r?.number_of_children),
    bookedOn: r?.booked_at || b.createdAt.toISOString(),
    money: {
      ...(r ? hostexPayout(r) : { total: b.totalAmount, commission: direct ? 0 : null, net: direct ? b.totalAmount : null }),
      received: received ?? null,
      balance: r?.payment?.balance_amount ?? null,
    },
    currency: r?.payment?.currency || "INR",
    notes: r ? [r.channel_remarks, r.remarks].filter(Boolean).join("\n") || null : b.bookingNotes,
    source: r ? "live" : b.hostexReservationCode ? "unavailable" : "os",
    href: "/guests/" + b.guest.id,
    canSend: !b.hostexReservationCode && b.unit.hostexPropertyId !== null && b.status !== "CANCELLED" && b.checkOut > new Date() && calendarEditEnabled(),
  }
}

export async function longStayDetails(id: string): Promise<BookingDetails | null> {
  const b = await prisma.longStayBooking.findUnique({
    where: { id },
    select: {
      id: true, guestName: true, contactNumber: true, email: true, occupants: true, status: true, checkIn: true, checkOut: true, createdAt: true,
      totalAmount: true, advancePaid: true, notes: true, unit: { select: { name: true } }, property: { select: { name: true } },
    },
  })
  if (!b) return null
  return {
    guest: { id: null, name: b.guestName, phone: normalizePhoneNumber(b.contactNumber) || null, email: b.email },
    unit: b.unit?.name ?? "", property: b.property.name, channel: "Long stay", reference: null, status: b.status,
    checkIn: b.checkIn.toISOString(), checkOut: b.checkOut.toISOString(), arrival: null, departure: null,
    nights: nightCount(b.checkIn, b.checkOut), guests: b.occupants, adults: null, children: null, bookedOn: b.createdAt.toISOString(),
    money: { total: b.totalAmount, commission: 0, net: b.totalAmount, received: b.advancePaid, balance: null },
    currency: "INR", notes: b.notes, source: "os", href: "/long-stay/" + b.id, canSend: false,
  }
}
