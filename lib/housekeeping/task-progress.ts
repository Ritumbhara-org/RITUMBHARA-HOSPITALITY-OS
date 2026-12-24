// Starting and completing a cleaning task. SERVER-ONLY. Used by the Operations board and by WhatsApp ACCEPT and DONE,
// so there is one set of rules. Sends no message and never changes a booking.
//
// Each step is one transaction that first locks the booking, then changes the task only if it is still in the
// expected state. Two clicks at once, or a cancellation at the same moment, therefore cannot both win.

import type { Prisma } from "@prisma/client"
import { eventBus } from "@/lib/events/bus"
import { checkoutTime } from "@/lib/feedback/rules"
import { activeHousekeepers, lockBooking } from "@/lib/operations/round-robin"
import { prisma } from "@/lib/prisma"
import { CHECKOUT_STATUSES, arrivalTime, bookingProblem, startBlock, type StartBlock } from "./task-rules"

type Tx = Prisma.TransactionClient
const DAY = 24 * 60 * 60 * 1000
const TASK = { id: true, unitId: true, propertyId: true, status: true, startedAt: true, reservationId: true, assignedToId: true } as const

export type StartResult = { ok: true } | { ok: false; reason: StartBlock | "NOT_FOUND" | "CHANGED" }

/**
 * PENDING -> IN_PROGRESS, for a task with an active housekeeper whose guest has left.
 * onlyFor: the housekeeper who asks. The task must still be theirs when it is written.
 */
export async function startCleaning(taskId: string, now: Date = new Date(), onlyFor?: string): Promise<StartResult> {
  const seen = await prisma.housekeepingTask.findUnique({ where: { id: taskId }, select: { reservationId: true } })
  if (!seen) return { ok: false, reason: "NOT_FOUND" }
  if (!seen.reservationId) return { ok: false, reason: "LOCKED" }
  const reservationId = seen.reservationId

  return prisma.$transaction(async (tx): Promise<StartResult> => {
    const booking = await lockBooking(tx, reservationId)
    const task = await tx.housekeepingTask.findUnique({ where: { id: taskId }, select: { ...TASK, assignedTo: { select: { isActive: true, department: true, propertyId: true } } } })
    if (!task) return { ok: false, reason: "NOT_FOUND" }
    const blocked = startBlock(task, booking, task.assignedTo, now)
    if (blocked) return { ok: false, reason: blocked }
    const { count } = await tx.housekeepingTask.updateMany({
      where: {
        id: taskId, reservationId, unitId: task.unitId, propertyId: task.propertyId, status: "PENDING", startedAt: null,
        assignedTo: { is: activeHousekeepers(task.propertyId) },
        ...(onlyFor === undefined ? {} : { assignedToId: onlyFor }),
      },
      data: { status: "IN_PROGRESS", startedAt: now },
    })
    return count === 1 ? { ok: true } : { ok: false, reason: "CHANGED" }
  })
}

export type CompleteResult =
  | { ok: true; roomAvailable: boolean }
  | { ok: false; reason: "NOT_FOUND" | "LOCKED" | "NOT_STARTED" | "COMPLETED" | "CHANGED" }

/**
 * IN_PROGRESS -> COMPLETED, once. Allowed even if the booking was cancelled or moved after cleaning started: the work
 * was done. The room becomes available only when nothing speaks against it (roomIsFree).
 * A task from before Week 9 (no booking) is refused, whoever asks.
 */
export async function completeCleaning(taskId: string, options: { photoUrls?: Prisma.InputJsonValue; now?: Date } = {}): Promise<CompleteResult> {
  const now = options.now ?? new Date()
  const seen = await prisma.housekeepingTask.findUnique({ where: { id: taskId }, select: { reservationId: true } })
  if (!seen) return { ok: false, reason: "NOT_FOUND" }
  if (!seen.reservationId) return { ok: false, reason: "LOCKED" }
  const reservationId = seen.reservationId

  const done = await prisma.$transaction(async (tx) => {
    const booking = await lockBooking(tx, reservationId)
    if (!booking) return { ok: false as const, reason: "LOCKED" as const }
    const { count } = await tx.housekeepingTask.updateMany({
      where: { id: taskId, reservationId, status: { in: ["ACCEPTED", "IN_PROGRESS"] } },
      data: { status: "COMPLETED", completedAt: now, ...(options.photoUrls === undefined ? {} : { photoUrls: options.photoUrls }) },
    })
    const task = await tx.housekeepingTask.findUnique({ where: { id: taskId }, select: TASK })
    if (count !== 1) {
      const reason = !task ? "NOT_FOUND" : task.status === "COMPLETED" ? "COMPLETED" : task.status === "PENDING" ? "NOT_STARTED" : "CHANGED"
      return { ok: false as const, reason: reason as "NOT_FOUND" | "COMPLETED" | "NOT_STARTED" | "CHANGED" }
    }

    // Cancelled or moved: neither the old room nor the new one is touched.
    const roomAvailable = !bookingProblem(task!, booking) && (await roomIsFree(tx, task!, checkoutTime(booking.checkOut), now))
    if (roomAvailable) await tx.unit.update({ where: { id: task!.unitId }, data: { status: "AVAILABLE" } })
    return { ok: true as const, roomAvailable, task: task! }
  })
  if (!done.ok) return done

  // After the commit, so stock is never taken for a completion that was rolled back. Taken once per task (listeners.ts).
  const { id, unitId, propertyId, assignedToId } = done.task
  await eventBus.emit("HOUSEKEEPING_TASK_COMPLETED", { taskId: id, unitId, propertyId, assignedToId })
  return { ok: true, roomAvailable: done.roomAvailable }
}

/**
 * May this cleaning turn the room AVAILABLE? Only from DIRTY or CLEANING, so never from OCCUPIED or MAINTENANCE, and
 * only with no guest in it, no other cleaning open for it and no later checkout still to be cleaned.
 * The room row stays locked until the commit, so two cleanings that finish together are judged one after the other.
 */
async function roomIsFree(tx: Tx, task: { id: string; unitId: string; reservationId: string | null }, leftAt: Date, now: Date): Promise<boolean> {
  const [unit] = await tx.$queryRaw<{ status: string }[]>`SELECT "status"::text AS "status" FROM "Unit" WHERE "id" = ${task.unitId} FOR NO KEY UPDATE`
  if (!unit || !["DIRTY", "CLEANING"].includes(unit.status)) return false

  // A guest who left early may have a booked checkout still ahead, and the room may have been sold again before it.
  const since = new Date(Math.min(leftAt.getTime(), now.getTime()) - DAY)
  const [bookings, longStays, openTasks] = await Promise.all([
    tx.reservation.findMany({
      where: { unitId: task.unitId, status: { in: CHECKOUT_STATUSES }, checkOut: { gte: since }, checkIn: { lte: new Date(now.getTime() + DAY) } },
      select: { id: true, status: true, checkIn: true, checkOut: true, housekeepingTask: { select: { status: true } } },
    }),
    tx.longStayBooking.findMany({ where: { unitId: task.unitId, status: { in: ["UPCOMING", "CHECKED_IN"] } }, select: { status: true, checkIn: true, checkOut: true } }),
    // Tasks from before Week 9 (no booking) that nobody started are stale and do not count.
    tx.housekeepingTask.findMany({
      where: { unitId: task.unitId, id: { not: task.id }, status: { not: "COMPLETED" }, OR: [{ reservationId: { not: null } }, { status: { not: "PENDING" } }] },
      select: { unitId: true, propertyId: true, status: true, reservation: { select: { status: true, unitId: true, propertyId: true } } },
    }),
  ])

  // Marked checked in, or due by now: Hostex bookings are marked only once a day, so a guest may be in before that.
  const guestIn = (b: { status: string; checkIn: Date; checkOut: Date }) =>
    b.status !== "CHECKED_OUT" && checkoutTime(b.checkOut) > now && (b.status === "CHECKED_IN" || arrivalTime(b.checkIn) <= now)
  if (bookings.some(guestIn)) return false
  // An admin marks long stays in and out by hand, so "checked in" holds whatever the dates say.
  if (longStays.some((s) => s.status === "CHECKED_IN" || guestIn(s))) return false

  if (openTasks.some((t) => t.status !== "PENDING" || !bookingProblem(t, t.reservation))) return false
  // A later checkout may not have its task yet.
  return !bookings.some((b) => {
    const leaves = checkoutTime(b.checkOut)
    return b.id !== task.reservationId && leaves >= leftAt && (b.status === "CHECKED_OUT" || leaves <= now) && b.housekeepingTask?.status !== "COMPLETED"
  })
}
