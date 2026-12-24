// One cleaning task per checkout. SERVER-ONLY.
//
// Two things call this: the "Check Out Guest" click (lib/housekeeping/listeners.ts) and the sweep behind
// /api/cron/housekeeping, which covers every checkout nobody clicked. The unique reservationId on HousekeepingTask
// lets only one of them create the task, however many run at once.
//
// HOUSEKEEPING_START_AT switches both on ("2026-12-28", or a full timestamp). While it is unset or unreadable no task
// is created, and checkouts before it never get one.
//
// It writes to HousekeepingTask and nothing else: no booking or unit status, no event, no message, no assignee.

import { prisma } from "@/lib/prisma"
import { parseStartAt } from "@/lib/feedback/config"
import { DAY, HOUR, checkoutTime } from "@/lib/feedback/rules"

export const CLEANING_TIME_MS = 3 * HOUR // booked checkout to due
export const LOOKBACK_MS = 2 * DAY // a missed run is made up for within this; older checkouts get no task

const CHECKOUT_STATUSES = ["CONFIRMED", "CHECKED_IN", "CHECKED_OUT"]

export type EnsureResult =
  | { outcome: "created" | "rescheduled" | "exists"; taskId: string }
  | { outcome: "skipped"; reason: "not_found" | "status" | "disabled" | "before_start" | "not_due" | "too_old" }

/** The first checkout that gets a task, or null while the feature is off. */
const startAt = () => parseStartAt(process.env.HOUSEKEEPING_START_AT)

type Task = { id: string; status: string; startedAt: Date | null; dueAt: Date | null }

/** Moves a task nobody has started to the booking's current checkout time. */
async function reschedule(task: Task, leavesAt: Date): Promise<EnsureResult> {
  const dueAt = new Date(leavesAt.getTime() + CLEANING_TIME_MS)
  const exists = { outcome: "exists" as const, taskId: task.id }
  if (task.status !== "PENDING" || task.startedAt || task.dueAt?.getTime() === dueAt.getTime()) return exists
  // Checked again in the write: someone may have started it, or another run moved it, since it was read.
  const moved = await prisma.housekeepingTask.updateMany({
    where: { id: task.id, status: "PENDING", startedAt: null, dueAt: task.dueAt },
    data: { scheduledFor: leavesAt, dueAt, overdueAlertedAt: null },
  })
  return moved.count === 1 ? { outcome: "rescheduled", taskId: task.id } : exists
}

/** Makes sure this booking's checkout has its cleaning task. Safe to call any number of times, from anywhere. */
export async function ensureCheckoutTask(reservationId: string, now: Date = new Date()): Promise<EnsureResult> {
  const booking = await prisma.reservation.findUnique({
    where: { id: reservationId },
    select: { unitId: true, propertyId: true, status: true, checkOut: true, housekeepingTask: true },
  })
  if (!booking) return { outcome: "skipped", reason: "not_found" }
  if (!CHECKOUT_STATUSES.includes(booking.status)) return { outcome: "skipped", reason: "status" }

  const leavesAt = checkoutTime(booking.checkOut)
  // A task that is already there is only kept in step with its booking, never repeated.
  if (booking.housekeepingTask) return reschedule(booking.housekeepingTask, leavesAt)

  const start = startAt()
  if (!start) return { outcome: "skipped", reason: "disabled" }
  // "now" counts too: a guest checked out early, before the start, left before it.
  if (leavesAt < start || now < start) return { outcome: "skipped", reason: "before_start" }
  // Marked checked out before the booked time: they have left, so the room can be cleaned already.
  if (leavesAt > now && booking.status !== "CHECKED_OUT") return { outcome: "skipped", reason: "not_due" }
  if (now.getTime() - leavesAt.getTime() > LOOKBACK_MS) return { outcome: "skipped", reason: "too_old" }

  try {
    const task = await prisma.housekeepingTask.create({
      data: {
        reservationId,
        unitId: booking.unitId,
        propertyId: booking.propertyId,
        type: "CHECKOUT_CLEAN",
        status: "PENDING",
        scheduledFor: leavesAt,
        dueAt: new Date(leavesAt.getTime() + CLEANING_TIME_MS),
        notes: "Created automatically for a checkout.",
      },
      select: { id: true },
    })
    return { outcome: "created", taskId: task.id }
  } catch (error) {
    if ((error as { code?: string })?.code !== "P2002") throw error
    // Another run created it a moment ago.
    const task = await prisma.housekeepingTask.findUnique({ where: { reservationId } })
    if (!task) throw error
    return reschedule(task, leavesAt)
  }
}

export interface SweepResult {
  enabled: boolean
  created: number
  rescheduled: number
  failed: number
}

/**
 * Creates the tasks that are missing for recent checkouts and moves the ones whose booking changed.
 * Does nothing at all while HOUSEKEEPING_START_AT is unset or unreadable.
 */
export async function sweepCheckoutTasks(now: Date = new Date()): Promise<SweepResult> {
  const result: SweepResult = { enabled: false, created: 0, rescheduled: 0, failed: 0 }
  const start = startAt()
  if (!start) return result
  result.enabled = true

  const oldest = now.getTime() - LOOKBACK_MS
  const from = Math.max(oldest, start.getTime())
  // Manual bookings store only a date, so the exact time is checked below. A day of slack covers the difference.
  const [missing, open] = await Promise.all([
    prisma.reservation.findMany({
      where: { status: { in: CHECKOUT_STATUSES }, checkOut: { gte: new Date(from - DAY), lte: now }, housekeepingTask: null },
      select: { id: true, checkOut: true },
      orderBy: { checkOut: "asc" },
    }),
    prisma.housekeepingTask.findMany({
      where: { status: "PENDING", startedAt: null, reservation: { status: { in: CHECKOUT_STATUSES }, checkOut: { gte: new Date(oldest - DAY) } } },
      select: { reservationId: true, dueAt: true, reservation: { select: { checkOut: true } } },
    }),
  ])

  const due = missing.filter((r) => {
    const leavesAt = checkoutTime(r.checkOut).getTime()
    return leavesAt >= from && leavesAt <= now.getTime()
  })
  const changed = open.filter((t) => t.reservation && t.dueAt?.getTime() !== checkoutTime(t.reservation.checkOut).getTime() + CLEANING_TIME_MS)

  for (const id of [...due.map((r) => r.id), ...changed.map((t) => t.reservationId as string)]) {
    try {
      const { outcome } = await ensureCheckoutTask(id, now)
      if (outcome === "created" || outcome === "rescheduled") result[outcome]++
    } catch (error) {
      // One bad booking must not stop the rest. It is tried again on the next run.
      result.failed++
      console.error("[Housekeeping] no task for reservation", id, (error as { code?: string })?.code ?? (error as Error)?.name)
    }
  }
  return result
}
