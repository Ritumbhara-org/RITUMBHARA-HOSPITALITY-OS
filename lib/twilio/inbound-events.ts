// MessageSid idempotency for the Twilio webhook. SERVER-ONLY.
//
// The first request to insert a MessageSid owns it; a repeat delivery is a DUPLICATE and is not processed again.
// UNAVAILABLE (no MessageSid, or the table cannot be written) keeps the existing chat and staff flows working,
// while anything that requires a claim (feedback actions) is refused.

import { prisma } from "@/lib/prisma"

export type InboundClaim = "NEW" | "DUPLICATE" | "UNAVAILABLE"

const SID = /^[A-Za-z0-9_-]{6,64}$/

export async function claimInbound(messageSid: string | null, signature: string, options: { reclaimFailed?: boolean } = {}): Promise<InboundClaim> {
  if (!messageSid || !SID.test(messageSid)) return "UNAVAILABLE"
  try {
    await prisma.twilioInboundEvent.create({ data: { messageSid, signature } })
    return "NEW"
  } catch (error) {
    if ((error as { code?: string })?.code !== "P2002") {
      console.error("[Twilio Webhook] could not record the message id")
      return "UNAVAILABLE"
    }
  }
  // Only handlers that are safe to repeat (feedback buttons) may re-run a delivery that failed part way.
  if (options.reclaimFailed) {
    const taken = await prisma.twilioInboundEvent.updateMany({ where: { messageSid, status: "FAILED" }, data: { status: "RECEIVED" } })
    if (taken.count === 1) return "NEW"
  }
  return "DUPLICATE"
}

export async function finishInbound(messageSid: string | null, ok: boolean): Promise<void> {
  if (!messageSid) return
  try {
    await prisma.twilioInboundEvent.updateMany({ where: { messageSid }, data: { status: ok ? "DONE" : "FAILED", completedAt: new Date() } })
  } catch {
    console.error("[Twilio Webhook] could not finish the message record")
  }
}

export const INBOUND_RETENTION_DAYS = 30

export async function pruneInboundEvents(now: Date = new Date()): Promise<number> {
  const cutoff = new Date(now.getTime() - INBOUND_RETENTION_DAYS * 24 * 60 * 60 * 1000)
  const res = await prisma.twilioInboundEvent.deleteMany({ where: { receivedAt: { lt: cutoff } } })
  return res.count
}
