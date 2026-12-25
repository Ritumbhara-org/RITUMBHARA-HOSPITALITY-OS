"use server"

import { requireAdmin } from "@/lib/auth/guard"
import { prisma } from "@/lib/prisma"
import { revalidatePath } from "next/cache"
import { eventBus } from "@/lib/events/bus"
import { ensureCheckoutTask } from "@/lib/housekeeping/checkout-tasks"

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
    return { success: true }
  } catch (error: any) {
    console.error("Failed to update reservation status:", error)
    return { success: false, error: error.message }
  }
}

export async function createReservation(formData: FormData) {
  await requireAdmin()
  try {
    const guestId = formData.get("guestId") as string
    const unitId = formData.get("unitId") as string
    const checkIn = formData.get("checkIn") as string
    const checkOut = formData.get("checkOut") as string
    const source = formData.get("source") as string
    const totalAmount = parseFloat(formData.get("totalAmount") as string)
    const bookingNotes = formData.get("bookingNotes") as string

    if (!guestId || !unitId || !checkIn || !checkOut) {
      throw new Error("Guest, Unit, Check-in and Check-out are required.")
    }

    const unit = await prisma.unit.findUnique({ where: { id: unitId } })
    if (!unit) throw new Error("Unit not found.")

    const checkInDate = new Date(checkIn);
    const checkOutDate = new Date(checkOut);

    // Prevent double booking for the same unit
    const overlapping = await prisma.reservation.findFirst({
      where: {
        unitId,
        status: {
          notIn: ["CANCELLED"]
        },
        checkIn: { lt: checkOutDate },
        checkOut: { gt: checkInDate }
      }
    });

    if (overlapping) {
      const start = overlapping.checkIn.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
      const end = overlapping.checkOut.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
      throw new Error(`Sorry, this unit is already reserved from ${start} to ${end}. Please choose other dates or select a different unit.`);
    }

    const reservation = await prisma.reservation.create({
      data: {
        guestId,
        unitId,
        propertyId: unit.propertyId,
        checkIn: new Date(checkIn),
        checkOut: new Date(checkOut),
        status: "CONFIRMED",
        source: source || "DIRECT",
        totalAmount: isNaN(totalAmount) ? 0 : totalAmount,
        bookingNotes: bookingNotes || null
      }
    })

    // Close these dates on Hostex (and so on Airbnb, Booking.com...) when HOSTEX_PUSH_BLOCKS is on.
    const { maybePushBlockForNewBooking } = await import("@/lib/hostex/sync")
    await maybePushBlockForNewBooking(reservation.unitId, reservation.checkIn, reservation.checkOut)

    await eventBus.emit('BOOKING_CREATED', { 
      reservationId: reservation.id, 
      guestId: reservation.guestId, 
      propertyId: reservation.propertyId, 
      externalBookingId: "direct", 
      status: reservation.status, 
      checkIn: reservation.checkIn, 
      checkOut: reservation.checkOut 
    });

    const now = new Date();
    const todayStr = now.toLocaleDateString();
    const checkInStr = reservation.checkIn.toLocaleDateString();
    
    if (checkInStr === todayStr) {
      await eventBus.emit('TODAY_CHECK_IN', {
        reservationId: reservation.id,
        guestId: reservation.guestId,
        propertyId: reservation.propertyId,
        externalBookingId: "direct",
        status: reservation.status,
        checkIn: reservation.checkIn,
        checkOut: reservation.checkOut
      });
    } else {
      const tomorrow = new Date(now);
      tomorrow.setDate(now.getDate() + 1);
      if (checkInStr === tomorrow.toLocaleDateString()) {
        await eventBus.emit('UPCOMING_CHECK_IN', {
          reservationId: reservation.id,
          guestId: reservation.guestId,
          propertyId: reservation.propertyId,
          externalBookingId: "direct",
          status: reservation.status,
          checkIn: reservation.checkIn,
          checkOut: reservation.checkOut
        });
      }
    }

    revalidatePath("/reservations")
    revalidatePath("/dashboard")
    return { success: true }
  } catch (error: any) {
    console.error("Failed to create reservation:", error)
    return { success: false, error: error.message }
  }
}

