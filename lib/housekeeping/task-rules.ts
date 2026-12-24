// Rules shared by the sweep, the board, the admin actions, the overdue alerts and staff commands. Pure: no database.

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

export const CLEANING_TIME_MS = 3 * HOUR // booked checkout to due

/** When the cleaning after this booking has to be finished. */
export const dueTime = (booking: { checkOut: Date }) => new Date(checkoutTime(booking.checkOut).getTime() + CLEANING_TIME_MS)

type DeadlineTask = { reservationId: string | null; status: string; startedAt: Date | null; dueAt: Date | null; unitId: string; propertyId: string }
type DeadlineBooking = { status: string; unitId: string; propertyId: string; checkOut: Date } | null | undefined

/**
 * The deadline that counts for this task now, or null when it has none: finished, from before Week 9 (no booking), or
 * not started and waiting for the sweep to follow a booking that was cancelled, moved or given another checkout.
 * A started task keeps its deadline until it is completed, whatever happens to the booking.
 */
export function activeDeadline(task: DeadlineTask, booking: DeadlineBooking): Date | null {
  if (!task.reservationId || !booking || !task.dueAt || task.status === "COMPLETED") return null
  const started = task.status !== "PENDING" || task.startedAt !== null
  if (!started && (bookingProblem(task, booking) || task.dueAt.getTime() !== dueTime(booking).getTime())) return null
  return task.dueAt
}

/** The one rule for "overdue". The board compares the same deadline with the clock in the browser. */
export function isOverdue(task: DeadlineTask, booking: DeadlineBooking, now: Date): boolean {
  const deadline = activeDeadline(task, booking)
  return deadline !== null && deadline < now
}
