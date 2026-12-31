// Bookings made by staff in the OS (direct, phone, walk-in). SERVER-ONLY.
//
// A unit is offered only when it is free in the OS (bookings and long stays) AND open on Hostex for every night, read
// live. Saving checks again under a per-unit lock, then adds the booking to Hostex so no channel sells the nights too.

import { Prisma } from "@prisma/client"
import { prisma } from "@/lib/prisma"
import { eventBus } from "@/lib/events/bus"
import { getAvailabilities, hostexConfigured, listProperties } from "@/lib/hostex/client"
import { closeNightsForBooking } from "@/lib/hostex/calendar-edit"
import { ensureNightsClosed, sendBookingToHostex } from "@/lib/hostex/direct-booking"
import { loadStays } from "@/lib/hostex/calendar-live"
import { PROPERTY_CHUNK, chunk } from "@/lib/hostex/calendar"
import { MAX_AHEAD_DAYS, addDays, isDate, nightsBetween } from "@/lib/hostex/calendar-plan"
import { sameName } from "@/lib/hostex/guest-audit"
import { istDateTime, istDay } from "@/lib/hostex/map"
import { notifyAdmin } from "@/lib/notifications/service"
import { normalizePhoneNumber } from "@/lib/utils/phone"

const MAX_NIGHTS = 90
export const BOOKING_SOURCES = ["DIRECT", "PHONE", "WALK_IN", "OTA"]

/** A problem to show to the person as it is. */
export class BookingError extends Error {}

export function bookingError(e: unknown): string {
  if (e instanceof BookingError) return e.message
  console.error("[new-booking]", e instanceof Error ? e.message : e)
  return "Couldn't check with Hostex or the database. Check the reservations list before trying again."
}

/** The nights of a stay, or an error for dates that can't be booked. */
export function bookingNights(checkIn: string, checkOut: string, today: string): string[] {
  if (!isDate(checkIn) || !isDate(checkOut)) throw new BookingError("Pick a check-in and a check-out date.")
  if (checkOut <= checkIn) throw new BookingError("Check-out must be after check-in.")
  if (checkIn < today) throw new BookingError("Check-in can't be in the past.")
  if (checkOut > addDays(today, MAX_AHEAD_DAYS)) throw new BookingError("Bookings more than a year ahead can't be made here.")
  const nights = nightsBetween(checkIn, addDays(checkOut, -1))
  if (nights.length > MAX_NIGHTS) throw new BookingError(`For more than ${MAX_NIGHTS} nights, use Long Stays.`)
  return nights
}

export interface FreeUnit { id: string; name: string; type: string; property: string }

export async function freeUnits(checkIn: string, checkOut: string): Promise<FreeUnit[]> {
  const nights = bookingNights(checkIn, checkOut, istDay(new Date()))
  const [first, last] = [nights[0], nights[nights.length - 1]]
  const [units, stays] = await Promise.all([
    prisma.unit.findMany({ select: { id: true, name: true, type: true, hostexPropertyId: true, property: { select: { name: true } } } }),
    loadStays(first, last),
  ])
  const taken = new Set(stays.map((s) => s.unitId))
  let open: (hostexPropertyId: number) => boolean = () => true
  if (hostexConfigured()) {
    // Only units Hostex still lists: a retired unit is not in this list and is not offered.
    const ids = (await listProperties()).map((p) => Number(p.id))
    const days = (await Promise.all(chunk(ids, PROPERTY_CHUNK).map((part) => getAvailabilities(part, first, last)))).flat()
    const byId = new Map(days.map((p) => [Number(p.id), new Map((p.availabilities ?? []).map((a) => [a.date, a.available]))]))
    open = (id) => nights.every((n) => byId.get(id)?.get(n) === true)
  }
  return units
    .filter((u) => !taken.has(u.id) && (u.hostexPropertyId === null || open(u.hostexPropertyId)))
    .map((u) => ({ id: u.id, name: u.name, type: u.type, property: u.property.name }))
    .sort((a, b) => a.property.localeCompare(b.property) || a.name.localeCompare(b.name, "en", { numeric: true }))
}

/** booked: in Hostex with details. closed_only: nights closed, details missing. open: still on sale there. */
export type HostexOutcome = "booked" | "closed_only" | "open" | "not_listed"
export interface BookingResult { id: string; hostex: HostexOutcome; problem: string | null }

export interface NewBookingInput {
  checkIn: string
  checkOut: string
  unitId: string
  guestId?: string
  newGuest?: { name: string; phone: string; email?: string }
  source: string
  totalAmount: number
  received?: number
  guests?: number
  /** Hostex custom channel and payment method, from directBookingOptions(). */
  channelId?: number
  methodId?: number
  notes?: string
}

async function guestIdFor(tx: Prisma.TransactionClient, input: NewBookingInput): Promise<string> {
  if (input.guestId) {
    const guest = await tx.guest.findUnique({ where: { id: String(input.guestId) }, select: { id: true } })
    if (!guest) throw new BookingError("That guest was not found. Search again.")
    return guest.id
  }
  const name = String(input.newGuest?.name ?? "").trim().slice(0, 120)
  const phone = normalizePhoneNumber(String(input.newGuest?.phone ?? ""))
  const email = String(input.newGuest?.email ?? "").trim().slice(0, 200) || null
  // The same person is matched on number and name together: families and agents share numbers.
  const known = await tx.guest.findMany({ where: { phone }, select: { id: true, name: true } })
  const same = known.find((g) => sameName(g.name) === sameName(name))
  return same?.id ?? (await tx.guest.create({ data: { name, phone, email } })).id
}

export async function createBooking(input: NewBookingInput, actor: string): Promise<BookingResult> {
  const today = istDay(new Date())
  const nights = bookingNights(input.checkIn, input.checkOut, today)
  if (!input.guestId) {
    if (!String(input.newGuest?.name ?? "").trim()) throw new BookingError("Enter the guest's name.")
    if (!/^\+\d{10,15}$/.test(normalizePhoneNumber(String(input.newGuest?.phone ?? "")))) throw new BookingError("Enter a full phone number.")
  }
  if (!BOOKING_SOURCES.includes(input.source)) throw new BookingError("Pick a booking source.")
  if (typeof input.totalAmount !== "number" || !Number.isFinite(input.totalAmount) || input.totalAmount < 0 || input.totalAmount > 10_000_000) throw new BookingError("Enter the total amount, or 0.")
  const total = Math.round(input.totalAmount * 100) / 100
  const received = Math.round((input.received ?? 0) * 100) / 100
  if (!Number.isFinite(received) || received < 0 || received > total) throw new BookingError("The amount received can't be more than the total.")
  if (input.guests !== undefined && (!Number.isInteger(input.guests) || input.guests < 1 || input.guests > 50)) throw new BookingError("Enter the number of guests, from 1 to 50.")
  if (!(await freeUnits(input.checkIn, input.checkOut)).some((u) => u.id === input.unitId)) throw new BookingError("This unit is no longer free for these dates. Pick another.")

  const checkIn = istDateTime(input.checkIn, process.env.HOSTEX_CHECKIN_TIME || "14:00")
  const checkOut = istDateTime(input.checkOut, process.env.HOSTEX_CHECKOUT_TIME || "11:00")
  const { booking, unit } = await prisma.$transaction(async (tx) => {
    // Two people saving the same unit at once: the second waits here, then sees the first booking.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${"new-booking:" + input.unitId}))`
    const unit = await tx.unit.findUniqueOrThrow({ where: { id: input.unitId }, select: { id: true, name: true, propertyId: true, hostexPropertyId: true } })
    if ((await loadStays(nights[0], nights[nights.length - 1], [unit.id], tx)).length) throw new BookingError("This unit was just booked for these dates. Pick another.")
    const booking = await tx.reservation.create({
      data: {
        guestId: await guestIdFor(tx, input), unitId: unit.id, propertyId: unit.propertyId, checkIn, checkOut,
        status: "CONFIRMED", source: input.source, totalAmount: total,
        paidAmount: received, paymentStatus: received === 0 ? "unreceived" : received < total ? "partial" : "received",
        bookingNotes: String(input.notes ?? "").trim().slice(0, 2000) || null,
      },
    })
    return { booking, unit }
  })

  // The booking goes to Hostex with the guest's details. If that fails, at least its nights are closed there.
  let hostex: HostexOutcome = "not_listed"
  let problem: string | null = null
  if (unit.hostexPropertyId !== null) {
    const sent = await sendBookingToHostex(booking.id, { channelId: input.channelId, methodId: input.methodId, guests: input.guests })
    const closed = sent.ok ? await ensureNightsClosed(unit, nights, actor) : await closeNightsForBooking(unit, nights, actor)
    hostex = !closed ? "open" : sent.ok ? "booked" : "closed_only"
    if (!sent.ok) problem = sent.error
    if (!closed) {
      await notifyAdmin({
        type: "SYNC_FAILED", severity: "ACTION", title: "Close these nights on Hostex",
        body: `${unit.name}, ${input.checkIn} to ${input.checkOut}, was booked in the OS but its nights could not be closed on Hostex. Close them there now, or a channel can sell them again.`,
        href: "/calendar",
      }).catch(() => {})
    }
  }

  const facts = { reservationId: booking.id, guestId: booking.guestId, propertyId: booking.propertyId, externalBookingId: "direct", status: booking.status, checkIn, checkOut }
  await eventBus.emit("BOOKING_CREATED", facts)
  if (input.checkIn === today) await eventBus.emit("TODAY_CHECK_IN", facts)
  else if (input.checkIn === addDays(today, 1)) await eventBus.emit("UPCOMING_CHECK_IN", facts)
  return { id: booking.id, hostex, problem }
}
