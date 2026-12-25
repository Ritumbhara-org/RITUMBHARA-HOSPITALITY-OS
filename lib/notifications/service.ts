// The admin notification feed: write, list and mark read. SERVER-ONLY.
//
// notifyAdmin() never throws. A notification is a side effect of something more important (a webhook, a booking
// sync, a guest request), so a failure here (for example the table has not been created yet) is logged and
// swallowed instead of breaking that flow.

import { prisma } from "@/lib/prisma"
import { clip, higherSeverity, safeHref, type NotificationDraft } from "./builders"
import { sendPushToAdmin } from "./push"

if (typeof window !== "undefined") {
  throw new Error("lib/notifications/service is server-only and must not be imported in browser code.")
}

export interface NotificationItem {
  id: string
  type: string
  severity: string
  title: string
  body: string | null
  href: string | null
  count: number
  read: boolean
  createdAt: string
}

const READ_RETENTION_DAYS = 30

export async function notifyAdmin(draft: NotificationDraft): Promise<void> {
  await recordNotification(draft)
}

/** The stored form of a draft, for a caller that saves it together with something else and sends the push itself. */
export function notificationRow(draft: NotificationDraft) {
  return {
    type: draft.type,
    severity: draft.severity,
    title: clip(draft.title, 140),
    body: draft.body ? clip(draft.body, 300) : null,
    href: safeHref(draft.href),
    groupKey: draft.groupKey ?? null,
    propertyId: draft.propertyId ?? null,
  }
}

/** Same as notifyAdmin, but resolves false when the alert could not be stored, for callers that retry. */
export async function recordNotification(draft: NotificationDraft, options: { push?: boolean } = {}): Promise<boolean> {
  try {
    const row = notificationRow(draft)
    const { title, body, href, severity } = row
    // Also goes to phones that turned alerts on. A repeat about the same thing reuses the tag, so the phone
    // replaces the earlier alert (and buzzes again) instead of stacking them.
    // Callers that need to know whether a phone accepted the alert send the push themselves.
    const alertPhones = async () => {
      if (options.push !== false) await sendPushToAdmin({ title, body, href, severity, groupKey: draft.groupKey })
    }

    if (draft.groupKey) {
      const existing = await prisma.adminNotification.findFirst({
        where: { groupKey: draft.groupKey, readAt: null },
        orderBy: { createdAt: "desc" },
      })
      if (existing) {
        await prisma.adminNotification.update({
          where: { id: existing.id },
          data: {
            title,
            body,
            href,
            severity: higherSeverity(existing.severity, severity),
            count: { increment: 1 },
            createdAt: new Date(),
          },
        })
        await alertPhones()
        return true
      }
    }

    await prisma.adminNotification.create({ data: row })
    await alertPhones()
    return true
  } catch (err) {
    console.error("[Notifications] could not record", draft.type, err)
    return false
  }
}

export async function listNotifications(limit = 30): Promise<{ items: NotificationItem[]; unread: number }> {
  const take = Math.min(Math.max(Math.trunc(limit) || 30, 1), 100)
  const [rows, unread] = await Promise.all([
    prisma.adminNotification.findMany({ orderBy: { createdAt: "desc" }, take }),
    prisma.adminNotification.count({ where: { readAt: null } }),
  ])
  return {
    unread,
    items: rows.map((r) => ({
      id: r.id,
      type: r.type,
      severity: r.severity,
      title: r.title,
      body: r.body,
      href: r.href,
      count: r.count,
      read: r.readAt !== null,
      createdAt: r.createdAt.toISOString(),
    })),
  }
}

/** Marks the given notifications read, or every unread one when no ids are passed. */
export async function markNotificationsRead(ids?: string[]): Promise<number> {
  const where = ids && ids.length > 0 ? { id: { in: ids.slice(0, 200) }, readAt: null } : { readAt: null }
  const res = await prisma.adminNotification.updateMany({ where, data: { readAt: new Date() } })
  return res.count
}

/** Deletes read notifications older than the retention period. Called from the daily cleanup job. */
export async function pruneNotifications(): Promise<number> {
  const cutoff = new Date(Date.now() - READ_RETENTION_DAYS * 24 * 60 * 60 * 1000)
  const res = await prisma.adminNotification.deleteMany({ where: { readAt: { not: null, lt: cutoff } } })
  return res.count
}
