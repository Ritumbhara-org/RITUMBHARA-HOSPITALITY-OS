// Saves guest messages that could not be saved when they arrived. SERVER-ONLY.
//
// The words are parked on the message's TwilioInboundEvent row and cleared once saved. Saving is idempotent, so a
// guest who sends the message again in the meantime does not end up with it twice.

import { prisma } from "@/lib/prisma"
import { notifyAdmin } from "@/lib/notifications/service"
import { guestMessageNotSaved } from "@/lib/notifications/builders"
import { feedbackConfig } from "./config"
import { handleFeedbackInbound } from "./inbound"
import { splitOptOut } from "./optout"

export const MAX_SAVE_TRIES = 8

export async function keepForRetry(
  messageSid: string,
  message: { from: string; text: string; repliedToSid?: string | null },
  now: Date = new Date(),
): Promise<boolean> {
  try {
    const kept = await prisma.twilioInboundEvent.updateMany({
      where: { messageSid },
      data: {
        status: "RETRY",
        fromPhone: message.from,
        text: message.text.slice(0, 4000),
        repliedToSid: message.repliedToSid ?? null,
        retryTries: 0,
        nextRetryAt: new Date(now.getTime() + 2 * 60 * 1000),
      },
    })
    return kept.count === 1
  } catch {
    console.error("[Feedback] could not park a message for retry")
    return false
  }
}

export async function retryUnsaved(now: Date = new Date(), limit = 10): Promise<number> {
  const rows = await prisma.twilioInboundEvent.findMany({
    where: { status: "RETRY", nextRetryAt: { lte: now } },
    orderBy: [{ retryTries: "asc" }, { receivedAt: "asc" }],
    take: limit,
  })
  let saved = 0
  for (const row of rows) {
    // With the feature switched off only opt-outs are acted on; other text waits rather than being dropped.
    if (!feedbackConfig().enabled && !splitOptOut(row.text || "").optOut) continue
    const claimed = await prisma.twilioInboundEvent.updateMany({
      where: { messageSid: row.messageSid, status: "RETRY", nextRetryAt: { lte: now } },
      data: { retryTries: { increment: 1 }, nextRetryAt: new Date(now.getTime() + 10 * 60 * 1000) },
    })
    if (claimed.count !== 1) continue
    try {
      await handleFeedbackInbound({
        from: row.fromPhone || "",
        text: row.text || "",
        repliedToSid: row.repliedToSid,
        messageSid: row.messageSid,
        now: row.receivedAt,
      })
      await prisma.twilioInboundEvent.updateMany({
        where: { messageSid: row.messageSid },
        data: { status: "DONE", completedAt: now, text: null, fromPhone: null, repliedToSid: null, nextRetryAt: null },
      })
      saved++
      // Classification, ticket and alerts follow in processPending, later in the same run.
    } catch {
      const tries = row.retryTries + 1
      const giveUp = tries >= MAX_SAVE_TRIES
      await prisma.twilioInboundEvent.updateMany({
        where: { messageSid: row.messageSid },
        data: giveUp ? { status: "RETRY_FAILED", nextRetryAt: null } : { nextRetryAt: new Date(now.getTime() + tries * 10 * 60 * 1000) },
      })
      if (giveUp) await notifyAdmin(guestMessageNotSaved({ eventId: row.messageSid }))
    }
  }
  return saved
}
