// MessageSid idempotency for the Twilio webhook. SERVER-ONLY.
//
// The first request to insert a MessageSid owns it; a repeat delivery is a DUPLICATE and is not processed again.
// UNAVAILABLE (no usable MessageSid, or the table cannot be written) means a repeat could not be recognised, so
// the webhook runs nothing for that message.
//
// Rows are kept for good. Twilio signatures carry no timestamp, so deleting a row would let an old, genuine
// "RESOLVE" be replayed and run again.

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
    // A message queued for a retry (lib/feedback/retry.ts) keeps that state.
    await prisma.twilioInboundEvent.updateMany({
      where: { messageSid, status: { notIn: ["RETRY", "RETRY_FAILED"] } },
      data: { status: ok ? "DONE" : "FAILED", completedAt: new Date() },
    })
  } catch {
    console.error("[Twilio Webhook] could not finish the message record")
  }
}
