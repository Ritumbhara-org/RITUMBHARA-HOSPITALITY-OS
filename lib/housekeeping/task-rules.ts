// Rules shared by the sweep, the board, the assign action and staff commands. Pure: no database.

import { HOUR, checkoutTime } from "@/lib/feedback/rules"

/** Bookings whose checkout needs cleaning. Anything else (cancelled, above all) must not have an open task. */
export const CHECKOUT_STATUSES = ["CONFIRMED", "CHECKED_IN", "CHECKED_OUT"]

export type BookingProblem = "CANCELLED" | "ROOM_CHANGED"

/** Why a task no longer matches its booking, or null when it does. Tasks from before Week 9 have no booking. */
export function bookingProblem(
  task: { unitId: string; propertyId: string },
  booking: { status: string; unitId: string; propertyId: string } | null | undefined,
): BookingProblem | null {
  if (!booking) return null
  if (!CHECKOUT_STATUSES.includes(booking.status)) return "CANCELLED"
  return booking.unitId === task.unitId && booking.propertyId === task.propertyId ? null : "ROOM_CHANGED"
}

/** When the guest is expected. A manual booking has only a date (00:00Z): it is taken as 13:00 IST, the check-in time. */
export function arrivalTime(checkIn: Date): Date {
  const dateOnly = checkIn.getUTCHours() === 0 && checkIn.getUTCMinutes() === 0 && checkIn.getUTCSeconds() === 0
  return dateOnly ? new Date(checkIn.getTime() + 7.5 * HOUR) : checkIn
}

export type StartBlock = "LOCKED" | "ALREADY_STARTED" | "BOOKING_CHANGED" | "GUEST_NOT_LEFT" | "NO_HOUSEKEEPER"

/** Why cleaning cannot start yet, or null when it can. */
export function startBlock(
  task: { reservationId: string | null; status: string; startedAt: Date | null; unitId: string; propertyId: string },
  booking: { status: string; unitId: string; propertyId: string; checkOut: Date } | null | undefined,
  assignee: { isActive: boolean; department: string; propertyId: string } | null | undefined,
  now: Date,
): StartBlock | null {
  if (!task.reservationId || !booking) return "LOCKED"
  if (task.status !== "PENDING" || task.startedAt) return "ALREADY_STARTED"
  if (bookingProblem(task, booking)) return "BOOKING_CHANGED"
  if (booking.status !== "CHECKED_OUT" && checkoutTime(booking.checkOut) > now) return "GUEST_NOT_LEFT"
  const allowed = assignee?.isActive && assignee.propertyId === task.propertyId && assignee.department.toLowerCase() === "housekeeping"
  return allowed ? null : "NO_HOUSEKEEPER"
}
