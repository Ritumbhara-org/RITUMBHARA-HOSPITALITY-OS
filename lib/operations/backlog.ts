// What has piled up in the OS, and why. SERVER-ONLY and READ-ONLY. Shown on /operations/backlog, without guest details.

import type { PrismaClient } from "@prisma/client"
import { isOverdue } from "@/lib/housekeeping/task-rules"
import { prisma } from "@/lib/prisma"
import { previewStaleStays, type StaleStay } from "@/lib/reservations/stale-stays"

export interface Backlog {
  stays: StaleStay[]
  /** Overdue cleaning per property. laterStay: another booking of that room has begun since, so it was probably cleaned. */
  cleaning: { property: string; overdue: number; notStarted: number; unassigned: number; laterStay: number }[]
  tickets: { id: string; category: string; status: string; place: string; assignee: string | null; createdAt: Date; slaDeadline: Date }[]
  notifications: { type: string; unread: number; oldest: Date }[]
}

const DONE = ["RESOLVED", "VERIFIED", "CLOSED"] as const

export async function getBacklog(now: Date = new Date(), db: PrismaClient = prisma): Promise<Backlog> {
  const [stays, tasks, tickets, unread] = await Promise.all([
    previewStaleStays(db, now),
    db.housekeepingTask.findMany({
      where: { reservationId: { not: null }, status: { not: "COMPLETED" }, dueAt: { lt: now } },
      include: { property: { select: { name: true } }, reservation: { select: { status: true, unitId: true, propertyId: true, checkOut: true } } },
    }),
    db.ticket.findMany({
      where: { status: { notIn: [...DONE] }, slaDeadline: { lt: now } },
      select: {
        id: true, category: true, status: true, createdAt: true, slaDeadline: true,
        unit: { select: { name: true } }, property: { select: { name: true } }, assignedTo: { select: { name: true } },
      },
      orderBy: { createdAt: "asc" },
    }),
    db.adminNotification.groupBy({ by: ["type"], where: { readAt: null }, _count: { _all: true }, _min: { createdAt: true } }),
  ])

  const overdue = tasks.filter((t) => isOverdue(t, t.reservation, now))
  const later = overdue.length
    ? await db.reservation.findMany({
        where: { unitId: { in: [...new Set(overdue.map((t) => t.unitId))] }, status: { in: ["CHECKED_IN", "CHECKED_OUT"] }, checkIn: { lte: now } },
        select: { unitId: true, checkIn: true },
      })
    : []
  const cleaning = new Map<string, Backlog["cleaning"][number]>()
  for (const t of overdue) {
    const row = cleaning.get(t.propertyId) ?? { property: t.property.name, overdue: 0, notStarted: 0, unassigned: 0, laterStay: 0 }
    row.overdue++
    if (t.status === "PENDING") row.notStarted++
    if (!t.assignedToId) row.unassigned++
    if (later.some((l) => l.unitId === t.unitId && l.checkIn >= t.reservation!.checkOut)) row.laterStay++
    cleaning.set(t.propertyId, row)
  }

  return {
    stays,
    cleaning: [...cleaning.values()].sort((a, b) => b.overdue - a.overdue),
    tickets: tickets.map(({ unit, property, assignedTo, ...t }) => ({ ...t, place: unit?.name ?? property.name, assignee: assignedTo?.name ?? null })),
    notifications: unread.map((n) => ({ type: n.type, unread: n._count._all, oldest: n._min.createdAt! })).sort((a, b) => b.unread - a.unread),
  }
}
