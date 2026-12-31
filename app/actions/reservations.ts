"use server"

import { requireAdmin } from "@/lib/auth/guard"
import { prisma } from "@/lib/prisma"
import { revalidatePath } from "next/cache"
import { eventBus } from "@/lib/events/bus"
import { ensureCheckoutTask } from "@/lib/housekeeping/checkout-tasks"
import { bookingDetails, longStayDetails, type BookingDetails } from "@/lib/reservations/details"
import { bookingError, createBooking, freeUnits, type FreeUnit, type NewBookingInput } from "@/lib/reservations/new-booking"

export async function updateReservationStatus(reservationId: string, status: string) {
  await requireAdmin()
  try {
    const reservation = await prisma.reservation.update({
      where: { id: reservationId },
      data: { status }
    })

    if (status === 'CHECKED_IN') {
      await prisma.unit.update({
        where: { id: reservation.unitId },
        data: { status: 'OCCUPIED' }
      })
      await eventBus.emit('GUEST_CHECKED_IN', { 
        reservationId: reservation.id, 
        guestId: reservation.guestId, 
        propertyId: reservation.propertyId, 
        externalBookingId: reservation.hostexReservationCode ? `hostex:${reservation.hostexReservationCode}` : reservation.intellistayReservationId || "direct", 
        status: reservation.status, 
        checkIn: reservation.checkIn, 
        checkOut: reservation.checkOut 
      });
    } else if (status === 'CHECKED_OUT') {
      await prisma.unit.update({
        where: { id: reservation.unitId },
        data: { status: 'DIRTY' }
      })
      await eventBus.emit('GUEST_CHECKED_OUT', { 
        reservationId: reservation.id, 
        guestId: reservation.guestId, 
        propertyId: reservation.propertyId, 
        externalBookingId: reservation.hostexReservationCode ? `hostex:${reservation.hostexReservationCode}` : reservation.intellistayReservationId || "direct", 
        status: reservation.status, 
        checkIn: reservation.checkIn, 
        checkOut: reservation.checkOut 
      });
    } else if (status === 'CANCELLED') {
      // Basic fallback to AVAILABLE if cancelled, though might need more robust checks
      await prisma.unit.update({
        where: { id: reservation.unitId },
        data: { status: 'AVAILABLE' }
      })
      // No event is raised for a cancellation made here, so its cleaning task is removed directly.
      await ensureCheckoutTask(reservation.id).catch((error) => console.error("[Housekeeping] cancelled booking", reservation.id, (error as Error)?.name))
    }

    revalidatePath("/reservations")
    revalidatePath("/dashboard")
    // A booking made in the OS closed its nights on Hostex. They are not reopened by themselves: someone may have
    // closed them for another reason, so staff open them on the calendar.
    const nightsStayClosed = status === "CANCELLED" && !reservation.hostexReservationCode && reservation.checkOut > new Date()
    return { success: true, nightsStayClosed }
  } catch (error: any) {
    console.error("Failed to update reservation status:", error)
    return { success: false, error: error.message }
  }
}

export async function freeUnitsAction(checkIn: string, checkOut: string): Promise<{ ok: true; units: FreeUnit[] } | { ok: false; error: string }> {
  await requireAdmin()
  try {
    return { ok: true, units: await freeUnits(checkIn, checkOut) }
  } catch (e) {
    return { ok: false, error: bookingError(e) }
  }
}

export async function createBookingAction(input: NewBookingInput): Promise<{ ok: true; closedOnHostex: boolean | null } | { ok: false; error: string }> {
  const session = await requireAdmin()
  try {
    const result = await createBooking(input, session.u)
    revalidatePath("/reservations")
    revalidatePath("/dashboard")
    return { ok: true, closedOnHostex: result.closedOnHostex }
  } catch (e) {
    return { ok: false, error: bookingError(e) }
  }
}

/** Guests for the booking form: by name or phone, or the one record a link points to. */
export async function findGuestsAction(query: { text?: string; id?: string }): Promise<{ id: string; name: string; phone: string }[]> {
  await requireAdmin()
  const select = { id: true, name: true, phone: true }
  if (query.id) return prisma.guest.findMany({ where: { id: String(query.id) }, select, take: 1 })
  const text = String(query.text ?? "").trim().slice(0, 80)
  if (text.length < 2) return []
  const digits = text.replace(/\D/g, "")
  return prisma.guest.findMany({
    where: { OR: [{ name: { contains: text, mode: "insensitive" } }, ...(digits.length >= 4 ? [{ phone: { contains: digits } }] : [])] },
    select, orderBy: { createdAt: "desc" }, take: 8,
  })
}

export async function bookingDetailsAction(kind: "booking" | "long-stay", id: string): Promise<BookingDetails | null> {
  await requireAdmin()
  return kind === "long-stay" ? longStayDetails(String(id)) : bookingDetails(String(id))
}
