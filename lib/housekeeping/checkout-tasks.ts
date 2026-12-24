// One cleaning task per checkout. SERVER-ONLY.
//
// Two things call this: the "Check Out Guest" click (lib/housekeeping/listeners.ts) and the sweep behind
// /api/cron/housekeeping, which covers every checkout nobody clicked. The unique reservationId on HousekeepingTask
// lets only one of them create the task, however many run at once.
//
// HOUSEKEEPING_START_AT switches both on ("2026-12-28", or a full timestamp). While it is unset or unreadable no task
// is created, and checkouts before it never get one.
//
// A new task goes to the property's next housekeeper. With none, it stays unassigned and the admin is told once.
// An unstarted task follows its booking: it moves with the checkout time and room, and goes when the booking is cancelled.
// A task someone has started is never changed here; the board shows when it no longer matches its booking.
//
// No booking or unit status is changed, no event is raised, and no guest or staff message is sent.

import { prisma } from "@/lib/prisma"
import { parseStartAt } from "@/lib/feedback/config"
import { DAY, checkoutTime } from "@/lib/feedback/rules"
import { housekeepingUnassigned } from "@/lib/notifications/builders"
import { recordNotification } from "@/lib/notifications/service"
import { activeHousekeepers, assignHousekeepingTaskRoundRobin } from "@/lib/operations/round-robin"
import { sendOnce } from "@/lib/whatsapp/send-once"
import { CHECKOUT_STATUSES, bookingProblem, dueTime } from "./task-rules"

export const LOOKBACK_MS = 2 * DAY // a missed run is made up for within this; older checkouts get no task
export const MAX_ASSIGN_PER_RUN = 10 // so that a long list cannot use up the run, and the overdue alerts after it

export type EnsureResult =
  | { outcome: "created" | "updated" | "removed" | "exists"; taskId: string }
  | { outcome: "skipped"; reason: "not_found" | "status" | "disabled" | "before_start" | "not_due" | "too_old" }

/** The first checkout that gets a task, or null while the feature is off. */
const startAt = () => parseStartAt(process.env.HOUSEKEEPING_START_AT)

type Task = { id: string; unitId: string; propertyId: string; status: string; startedAt: Date | null; dueAt: Date | null }
type Booking = { unitId: string; propertyId: string; status: string; checkOut: Date }

/** Brings a task nobody has started in line with its booking. */
async function followBooking(task: Task, booking: Booking): Promise<EnsureResult> {
  const exists = { outcome: "exists" as const, taskId: task.id }
  if (task.status !== "PENDING" || task.startedAt) return exists
  // Repeated in each write: someone may have started the task, or another run changed it, since it was read.
  const unstarted = { id: task.id, status: "PENDING" as const, startedAt: null }

  if (!CHECKOUT_STATUSES.includes(booking.status)) {
    const removed = await prisma.housekeepingTask.deleteMany({ where: { ...unstarted, reservation: { status: { notIn: CHECKOUT_STATUSES } } } })
    return removed.count === 1 ? { outcome: "removed", taskId: task.id } : exists
  }

  const dueAt = dueTime(booking)
  const sameTime = task.dueAt?.getTime() === dueAt.getTime()
  const sameProperty = task.propertyId === booking.propertyId
  if (sameTime && sameProperty && task.unitId === booking.unitId) return exists
  const updated = await prisma.housekeepingTask.updateMany({
    where: { ...unstarted, dueAt: task.dueAt, unitId: task.unitId, propertyId: task.propertyId },
    data: {
      unitId: booking.unitId,
      propertyId: booking.propertyId,
      scheduledFor: checkoutTime(booking.checkOut),
      dueAt,
      ...(sameTime ? {} : { overdueAlertedAt: null }),
      // A housekeeper belongs to one property, so a move to another one needs a new assignee.
      ...(sameProperty ? {} : { assignedToId: null }),
    },
  })
  if (updated.count !== 1) return exists
  if (!sameProperty) await assignOrAlert(task.id)
  return { outcome: "updated", taskId: task.id }
}

const unassignedKey = (taskId: string) => `housekeeping_unassigned:${taskId}`

/** Assigns the task, or tells the admin once that nobody can take it. Never throws: the task matters more. */
async function assignOrAlert(taskId: string): Promise<"assigned" | "needs_assignment" | "not_open" | "booking_changed" | "failed"> {
  try {
    const result = await assignHousekeepingTaskRoundRobin(taskId)
    if (result !== "no_housekeeper") return result
    // The key is kept for good, so reading or clearing the alert does not bring it back. A failed save is retried.
    await sendOnce(unassignedKey(taskId), async () => {
      const task = await prisma.housekeepingTask.findUnique({ where: { id: taskId }, select: { propertyId: true, unit: { select: { name: true } }, property: { select: { name: true } } } })
      if (!task) return { success: false }
      return { success: await recordNotification(housekeepingUnassigned({ taskId, unitName: task.unit.name, propertyName: task.property.name, propertyId: task.propertyId })) }
    })
    return "needs_assignment"
  } catch (error) {
    console.error("[Housekeeping] could not assign task", taskId, (error as { code?: string })?.code ?? (error as Error)?.name)
    return "failed"
  }
}

/** Makes sure this booking's checkout has its cleaning task. Safe to call any number of times, from anywhere. */
export async function ensureCheckoutTask(reservationId: string, now: Date = new Date()): Promise<EnsureResult> {
  const booking = await prisma.reservation.findUnique({
    where: { id: reservationId },
    select: { unitId: true, propertyId: true, status: true, checkOut: true, housekeepingTask: true },
  })
  if (!booking) return { outcome: "skipped", reason: "not_found" }
  // A task that is already there is only kept in step with its booking, never repeated.
  if (booking.housekeepingTask) return followBooking(booking.housekeepingTask, booking)
  if (!CHECKOUT_STATUSES.includes(booking.status)) return { outcome: "skipped", reason: "status" }

  const leavesAt = checkoutTime(booking.checkOut)
  const start = startAt()
  if (!start) return { outcome: "skipped", reason: "disabled" }
  // "now" counts too: a guest checked out early, before the start, left before it.
  if (leavesAt < start || now < start) return { outcome: "skipped", reason: "before_start" }
  // Marked checked out before the booked time: they have left, so the room can be cleaned already.
  if (leavesAt > now && booking.status !== "CHECKED_OUT") return { outcome: "skipped", reason: "not_due" }
  if (now.getTime() - leavesAt.getTime() > LOOKBACK_MS) return { outcome: "skipped", reason: "too_old" }

  let taskId: string
  try {
    const task = await prisma.housekeepingTask.create({
      data: {
        reservationId,
        unitId: booking.unitId,
        propertyId: booking.propertyId,
        type: "CHECKOUT_CLEAN",
        status: "PENDING",
        scheduledFor: leavesAt,
        dueAt: dueTime(booking),
        notes: "Created automatically for a checkout.",
      },
      select: { id: true },
    })
    taskId = task.id
  } catch (error) {
    if ((error as { code?: string })?.code !== "P2002") throw error
    // Another run created it a moment ago.
    const task = await prisma.housekeepingTask.findUnique({ where: { reservationId } })
    if (!task) throw error
    return followBooking(task, booking)
  }
  await assignOrAlert(taskId)
  return { outcome: "created", taskId }
}

export interface SweepResult {
  enabled: boolean
  created: number
  updated: number
  removed: number
  /** Open tasks nobody can take: their property has no housekeeper. */
  needsAssignment: number
  /** Open tasks a housekeeper will get in a later run, because this one reached MAX_ASSIGN_PER_RUN. */
  deferred: number
  failed: number
}

/**
 * Creates the tasks that are missing for recent checkouts, brings unstarted ones in line with their booking, and
 * tries again to assign the ones nobody has, at most MAX_ASSIGN_PER_RUN of them.
 * Does nothing at all while HOUSEKEEPING_START_AT is unset or unreadable.
 */
export async function sweepCheckoutTasks(now: Date = new Date()): Promise<SweepResult> {
  const result: SweepResult = { enabled: false, created: 0, updated: 0, removed: 0, needsAssignment: 0, deferred: 0, failed: 0 }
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
      where: { status: "PENDING", startedAt: null, reservationId: { not: null } },
      select: { reservationId: true, unitId: true, propertyId: true, dueAt: true, reservation: { select: { checkOut: true, status: true, unitId: true, propertyId: true } } },
    }),
  ])

  const due = missing.filter((r) => {
    const leavesAt = checkoutTime(r.checkOut).getTime()
    return leavesAt >= from && leavesAt <= now.getTime()
  })
  const changed = open.filter((t) => t.reservation && (bookingProblem(t, t.reservation) || t.dueAt?.getTime() !== dueTime(t.reservation).getTime()))

  for (const id of [...due.map((r) => r.id), ...changed.map((t) => t.reservationId as string)]) {
    try {
      const { outcome } = await ensureCheckoutTask(id, now)
      if (outcome === "created" || outcome === "updated" || outcome === "removed") result[outcome]++
    } catch (error) {
      // One bad booking must not stop the rest. It is tried again on the next run.
      result.failed++
      console.error("[Housekeeping] no task for reservation", id, (error as { code?: string })?.code ?? (error as Error)?.name)
    }
  }

  // Oldest first, so that turns are taken in order. One whose booking no longer matches is left out: it may have changed
  // since the step above, or that step may have failed for it. The booking is looked at again before anyone gets it.
  const unassigned = await prisma.housekeepingTask.findMany({
    where: { status: "PENDING", startedAt: null, assignedToId: null, reservationId: { not: null } },
    select: { id: true, unitId: true, propertyId: true, reservation: { select: { status: true, unitId: true, propertyId: true } } },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  })
  const waiting = unassigned.filter((t) => !bookingProblem(t, t.reservation))
  if (waiting.length === 0) return result

  const properties = [...new Set(waiting.map((t) => t.propertyId))]
  const staffed = await prisma.teamMember.findMany({ where: { OR: properties.map(activeHousekeepers) }, distinct: ["propertyId"], select: { propertyId: true } })
  const hasHousekeeper = new Set(staffed.map((m) => m.propertyId))
  const assignable = waiting.filter((t) => hasHousekeeper.has(t.propertyId))
  const nobody = new Set(waiting.filter((t) => !hasHousekeeper.has(t.propertyId)).map((t) => t.id))

  const batch = assignable.slice(0, MAX_ASSIGN_PER_RUN).map((t) => t.id)
  result.deferred = assignable.length - batch.length

  // A property can be without a housekeeper for weeks. Once the admin was told about a task there, it costs a run
  // nothing more until somebody is added. The database finds the few not told yet, so no list of tasks is sent to it.
  const places = MAX_ASSIGN_PER_RUN - batch.length
  if (places > 0 && nobody.size > 0) {
    const leftOut = unassigned.length - waiting.length // their booking changed: read as well, so they take no place
    const untold = await prisma.$queryRaw<{ id: string }[]>`
      SELECT t."id" FROM "HousekeepingTask" t
      WHERE t."status" = 'PENDING' AND t."startedAt" IS NULL AND t."assignedToId" IS NULL AND t."reservationId" IS NOT NULL
        AND t."propertyId" = ANY(${properties.filter((id) => !hasHousekeeper.has(id))})
        AND NOT EXISTS (SELECT 1 FROM "MessageClaim" c WHERE c."key" = ${unassignedKey("")} || t."id")
      ORDER BY t."createdAt", t."id" LIMIT ${places + leftOut}`
    batch.push(...untold.map((t) => t.id).filter((id) => nobody.has(id)).slice(0, places))
  }

  // Those tried now are counted by their outcome.
  result.needsAssignment = nobody.size - batch.filter((id) => nobody.has(id)).length
  for (const id of batch) {
    const outcome = await assignOrAlert(id)
    if (outcome === "needs_assignment") result.needsAssignment++
    if (outcome === "failed") result.failed++
  }
  return result
}
