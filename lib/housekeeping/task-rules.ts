// Rules shared by the sweep, the board, the assign action and staff commands. Pure: no database.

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
