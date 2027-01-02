// Once a day the brains read the new chats and suggest facts from what the team told guests. SERVER-ONLY.
// A suggestion is never used before the admin approves it: people also make mistakes in a chat.

import { prisma } from "@/lib/prisma"
import { istDay } from "@/lib/hostex/map"
import { HOSTEX_THREAD_PREFIX } from "@/lib/hostex/sync"
import { brainLearned } from "@/lib/notifications/builders"
import { notifyAdmin } from "@/lib/notifications/service"
import { learnFromMessages } from "./learn"
import { askModel, type Ask } from "./model"

/** Two days, so one missed run loses nothing. What is already known or was refused is not suggested again. */
const LOOK_BACK_MS = 48 * 3_600_000

export async function learnDaily(x: { deadline: number; now?: Date; ask?: Ask }): Promise<{ units: number; proposed: number; failed: number; skipped: number }> {
  const now = x.now ?? new Date()
  const since = new Date(now.getTime() - LOOK_BACK_MS)
  const chats = await prisma.inboxConversation.findMany({
    where: { replyTo: { startsWith: HOSTEX_THREAD_PREFIX }, lastMessageAt: { gte: since } },
    select: { id: true, reservation: { select: { unitId: true } } },
  })
  // Before a booking, the automatic-reply log knows which listing the guest asked about.
  const asked = await prisma.autoReply.findMany({ where: { conversationId: { in: chats.filter((c) => !c.reservation?.unitId).map((c) => c.id) }, unitId: { not: null } }, orderBy: { createdAt: "asc" }, select: { conversationId: true, unitId: true } })
  const unitOf = new Map(asked.map((a) => [a.conversationId, a.unitId]))
  const byUnit = new Map<string, string[]>()
  for (const c of chats) {
    const unit = c.reservation?.unitId ?? unitOf.get(c.id)
    if (unit) byUnit.set(unit, [...(byUnit.get(unit) ?? []), c.id])
  }

  const result = { units: 0, proposed: 0, failed: 0, skipped: 0 }
  const learned: string[] = []
  for (const [unitId, ids] of byUnit) {
    if (Date.now() > x.deadline) { result.skipped++; continue }
    try {
      const r = await learnFromMessages(unitId, x.ask ?? askModel, { ids, since })
      result.units++
      result.proposed += r.proposed
      if (r.proposed) learned.push(unitId)
    } catch (e) {
      result.failed++
      console.error("[brain] daily learning:", (e as Error)?.name)
    }
  }
  if (result.proposed) {
    const names = await prisma.unit.findMany({ where: { id: { in: learned } }, select: { name: true }, orderBy: { name: "asc" } })
    await notifyAdmin(brainLearned({ facts: result.proposed, units: names.map((u) => u.name), day: istDay(now) }))
  }
  return result
}
