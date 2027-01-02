// SERVER-ONLY.
import { prisma } from "@/lib/prisma"

/**
 * Marks the alerts about things that have now been dealt with as read: an opened conversation, a finished cleaning, a
 * closed ticket. Only the exact subjects given, never everything. Never throws: the work itself is already saved.
 */
export async function clearNotificationsAbout(groupKeys: string[]): Promise<void> {
  if (!groupKeys.length) return
  try {
    await prisma.adminNotification.updateMany({ where: { groupKey: { in: groupKeys }, readAt: null }, data: { readAt: new Date() } })
  } catch (err) {
    console.error("[Notifications] could not clear", (err as { code?: string })?.code ?? (err as Error)?.name)
  }
}
