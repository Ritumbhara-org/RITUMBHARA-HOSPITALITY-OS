// Direct bookings made in the OS, saved in Hostex as real reservations (guest, contact, dates, money, notes).
// SERVER-ONLY. WRITES TO HOSTEX. Off unless HOSTEX_CALENDAR_EDIT=true.
//
// The OS booking id is sent as Hostex's channel_id, so trying again returns the same Hostex booking and never makes a
// second one. That id is also how the OS knows later that it made a booking, and may cancel it.

import { prisma } from "@/lib/prisma"
import {
  HostexError, cancelHostexReservation, createHostexReservation, getAvailabilities, getReservation, listCustomChannels, listIncomeMethods,
  type HostexOption,
} from "./client"
import { calendarEditEnabled, closeNightsForBooking } from "./calendar-edit"
import { nightsBetween, stayNights } from "./calendar-plan"
import { istDay } from "./map"

export interface DirectBookingOptions { channels: HostexOption[]; methods: HostexOption[] }
export interface DirectBookingExtras { channelId?: number; methodId?: number; guests?: number }

const isDirect = (o: HostexOption) => /^\s*(hostex\s+)?direct(\s+booking)?\s*$/i.test(o.name)

export async function directBookingOptions(): Promise<DirectBookingOptions> {
  const [channels, methods] = await Promise.all([listCustomChannels(), listIncomeMethods()])
  // "Direct" first, so it is what the form starts with.
  return { channels: [...channels].sort((a, b) => Number(isDirect(b)) - Number(isDirect(a))), methods }
}

export type SendResult = { ok: true; code: string } | { ok: false; error: string }

/** Creates (or finds again) the Hostex reservation for an OS booking and links the two. Never throws. */
export async function sendBookingToHostex(reservationId: string, extras: DirectBookingExtras = {}): Promise<SendResult> {
  try {
    if (!calendarEditEnabled()) return { ok: false, error: "Sending to Hostex is turned off." }
    const b = await prisma.reservation.findUnique({
      where: { id: reservationId },
      include: { guest: { select: { name: true, phone: true, email: true } }, unit: { select: { hostexPropertyId: true } } },
    })
    if (!b) return { ok: false, error: "Booking not found." }
    if (b.hostexReservationCode) return { ok: true, code: b.hostexReservationCode }
    if (b.unit.hostexPropertyId === null) return { ok: false, error: "This unit is not on Hostex." }
    if (b.status === "CANCELLED") return { ok: false, error: "This booking is cancelled." }
    if (!/^[A-Za-z0-9]{1,32}$/.test(b.id)) return { ok: false, error: "This booking can't be sent to Hostex. Add it there by hand." }

    const { channels, methods } = await directBookingOptions()
    const channel = extras.channelId === undefined ? channels[0] : channels.find((c) => c.id === extras.channelId)
    const method = extras.methodId === undefined ? methods[0] : methods.find((m) => m.id === extras.methodId)
    if (!channel) return { ok: false, error: "Hostex has no such booking channel. Add one named Direct in Hostex, under Custom options." }
    if (!method) return { ok: false, error: "Hostex has no such payment method. Check Custom options in Hostex." }

    const made = await createHostexReservation({
      property_id: b.unit.hostexPropertyId,
      custom_channel_id: channel.id,
      check_in_date: istDay(b.checkIn),
      check_out_date: istDay(b.checkOut),
      guest_name: b.guest.name,
      currency: "INR",
      rate_amount: b.totalAmount,
      commission_amount: 0,
      received_amount: b.paidAmount ?? 0,
      income_method_id: method.id,
      ...(extras.guests ? { number_of_guests: extras.guests } : {}),
      ...(b.guest.email ? { email: b.guest.email } : {}),
      ...(b.guest.phone ? { mobile: b.guest.phone } : {}),
      ...(b.bookingNotes ? { remarks: b.bookingNotes } : {}),
      channel_id: b.id,
    })
    if (made.status && made.status !== "accepted") return { ok: false, error: `Hostex has this booking as "${made.status}". Check it there.` }
    // Hostex's own live event may have linked them already; both write the same code.
    await prisma.reservation.update({ where: { id: b.id }, data: { hostexReservationCode: made.reservation_code, sourceDetail: b.sourceDetail ?? channel.name } })
    return { ok: true, code: made.reservation_code }
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e)
    console.error("[direct-booking]", message)
    return { ok: false, error: e instanceof HostexError ? `Hostex refused the booking: ${message.replace(/^Hostex \S+ \S+ failed: /, "")}` : "Hostex didn't answer. Try again: it will not be added twice." }
  }
}

/** A Hostex booking should close its own nights. Checks, and closes them if any is still on sale. */
export async function ensureNightsClosed(unit: { id: string; hostexPropertyId: number | null }, nights: string[], actor: string, waits = [1500, 3000]): Promise<boolean> {
  if (unit.hostexPropertyId === null || !nights.length) return false
  for (const ms of waits) {
    await new Promise((r) => setTimeout(r, ms))
    try {
      const [p] = await getAvailabilities([unit.hostexPropertyId], nights[0], nights[nights.length - 1])
      const open = new Map((p?.availabilities ?? []).map((a) => [a.date, a.available]))
      if (nights.every((n) => open.get(n) === false)) return true
    } catch {
      /* try again, then close them to be safe */
    }
  }
  return closeNightsForBooking(unit, nights, actor)
}

/**
 * Before the OS cancels a booking: cancels it in Hostex too, if the OS made it there. Channel bookings (Airbnb...) and
 * bookings made in Hostex by hand are left alone. Throws when Hostex could not cancel, so the OS doesn't go ahead.
 */
export async function cancelOwnHostexBooking(b: { id: string; hostexReservationCode: string | null }): Promise<boolean> {
  if (!b.hostexReservationCode || !calendarEditEnabled()) return false
  const r = await getReservation(b.hostexReservationCode)
  if (!r || r.channel_id !== b.id) return false
  if (r.status !== "cancelled") await cancelHostexReservation(b.hostexReservationCode)
  return true
}

/** Whether the OS also closed any of these nights by itself: that block stays after the booking is cancelled. */
export async function closedByOs(b: { unitId: string; checkIn: Date; checkOut: Date; createdAt: Date }): Promise<boolean> {
  const n = stayNights(b)
  if (!n) return false
  const row = await prisma.hostexCalendarChange.findFirst({
    where: { unitId: b.unitId, kind: "AVAILABILITY", newValue: "closed", status: { not: "FAILED" }, createdAt: { gte: b.createdAt }, dates: { hasSome: nightsBetween(n.first, n.last) } },
    select: { id: true },
  })
  return row !== null
}
