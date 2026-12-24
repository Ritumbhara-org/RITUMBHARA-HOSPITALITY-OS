// Tells the admin, once per deadline, that a cleaning task is overdue. SERVER-ONLY. Runs after the sweep, from
// /api/cron/housekeeping. What counts as overdue is decided in task-rules.ts, the same rule the board uses.
//
// The claim and the bell alert are saved in one transaction. Runs at the same moment cannot both alert, and a run that
// fails or stops halfway saves neither, so the next one starts again.
//
// The phone push follows from the saved bell alert, once. If no phone took it, later runs try that same alert again.
//
// Only the admin is told. No staff message, event, booking, room or ticket change.

import { DAY } from "@/lib/feedback/rules"
import { housekeepingOverdue, overdueGroupKey, type NotificationSeverity } from "@/lib/notifications/builders"
import { sendPushToAdmin } from "@/lib/notifications/push"
import { notificationRow } from "@/lib/notifications/service"
import { lockBooking } from "@/lib/operations/round-robin"
import { prisma } from "@/lib/prisma"
import { sendOnce } from "@/lib/whatsapp/send-once"
import { isOverdue } from "./task-rules"

export const MAX_ALERTS_PER_RUN = 10
export const PUSH_RETRY_MS = DAY // after this the alert stays in the bell only
const TYPE = "HOUSEKEEPING_OVERDUE"

export interface OverdueResult {
  overdueAlerted: number
  overdueFailed: number
}

export async function alertOverdueTasks(now: Date = new Date()): Promise<OverdueResult> {
  const result: OverdueResult = { overdueAlerted: 0, overdueFailed: 0 }
  const candidates = await prisma.housekeepingTask.findMany({
    where: { reservationId: { not: null }, status: { not: "COMPLETED" }, dueAt: { lt: now }, overdueAlertedAt: null },
    include: { reservation: { select: { status: true, unitId: true, propertyId: true, checkOut: true } } },
    orderBy: [{ dueAt: "asc" }, { id: "asc" }],
  })
  // Tasks the sweep still has to correct are left out first, so they do not use up places.
  const overdue = candidates.filter((t) => isOverdue(t, t.reservation, now)).slice(0, MAX_ALERTS_PER_RUN)

  for (const { id, reservationId } of overdue) {
    try {
      if (await claimAndSave(id, reservationId as string, now)) result.overdueAlerted++
    } catch (error) {
      result.overdueFailed++
      console.error("[Housekeeping] overdue alert not saved for task", id, (error as { code?: string })?.code ?? (error as Error)?.name)
    }
  }
  // The bell alerts are saved by now, so a problem here must not fail the run.
  await pushSavedAlerts(now).catch((error) => console.error("[Housekeeping] overdue pushes not sent", (error as Error)?.name))
  return result
}

const pushKey = (notificationId: string) => `housekeeping_overdue_push:${notificationId}`

/**
 * Sends the push for saved alerts that no phone has taken yet: new ones, and ones that failed in an earlier run.
 * Not for an alert the admin has read, one older than PUSH_RETRY_MS, or a task that is no longer overdue.
 * sendOnce lets one run at a time send it, and gives the key back when no phone took it. No bell alert is written.
 */
async function pushSavedAlerts(now: Date): Promise<void> {
  const since = { gt: new Date(now.getTime() - PUSH_RETRY_MS) }
  const saved = await prisma.adminNotification.findMany({
    where: { type: TYPE, readAt: null, createdAt: since },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  })
  if (saved.length === 0) return
  const [taken, tasks] = await Promise.all([
    prisma.messageClaim.findMany({ where: { key: { in: saved.map((a) => pushKey(a.id)) } }, select: { key: true } }),
    prisma.housekeepingTask.findMany({
      where: { reservationId: { not: null }, status: { not: "COMPLETED" }, overdueAlertedAt: since },
      include: { reservation: { select: { status: true, unitId: true, propertyId: true, checkOut: true } } },
    }),
  ])
  const done = new Set(taken.map((c) => c.key))
  // The alert's own time must match the task's: an alert for an earlier deadline is out of date.
  const current = new Set(tasks.filter((t) => isOverdue(t, t.reservation, now)).map((t) => `${overdueGroupKey(t.id)} ${t.overdueAlertedAt?.getTime()}`))
  const waiting = saved.filter((a) => !done.has(pushKey(a.id)) && current.has(`${a.groupKey} ${a.createdAt.getTime()}`)).slice(0, MAX_ALERTS_PER_RUN)

  await Promise.all(
    waiting.map(({ id, title, body, href, severity, groupKey }) =>
      sendOnce(pushKey(id), async () => ({
        success: (await sendPushToAdmin({ title, body, href, severity: severity as NotificationSeverity, groupKey })) > 0,
      })).catch((error) => console.error("[Housekeeping] overdue push not sent for alert", id, (error as Error)?.name)),
    ),
  )
}

/** False when there is nothing to tell: finished, changed or already claimed in the meantime. */
async function claimAndSave(taskId: string, reservationId: string, now: Date): Promise<boolean> {
  return prisma.$transaction(async (tx) => {
    const booking = await lockBooking(tx, reservationId)
    const task = await tx.housekeepingTask.findUnique({
      where: { id: taskId },
      include: { unit: { select: { name: true } }, property: { select: { name: true } }, assignedTo: { select: { name: true } } },
    })
    if (!task?.dueAt || !isOverdue(task, booking, now)) return false

    const { count } = await tx.housekeepingTask.updateMany({
      where: { id: taskId, reservationId, dueAt: task.dueAt, status: { not: "COMPLETED" }, overdueAlertedAt: null },
      data: { overdueAlertedAt: now },
    })
    if (count !== 1) return false
    // The sweep empties overdueAlertedAt when the deadline moves. If it moves back to one already alerted, this key
    // stops a second alert for it.
    const key = `housekeeping_overdue:${taskId}:${task.dueAt.toISOString()}`
    const first = await tx.messageClaim.createMany({ data: [{ key }], skipDuplicates: true })
    if (first.count !== 1) return false

    const row = notificationRow(
      housekeepingOverdue({
        taskId, unitName: task.unit.name, propertyName: task.property.name, propertyId: task.propertyId,
        dueAt: task.dueAt, started: task.status !== "PENDING", assigneeName: task.assignedTo?.name,
      }),
    )
    await tx.adminNotification.create({ data: { ...row, createdAt: now } }) // the same time as the claim, see pushSavedAlerts
    return true
  })
}
