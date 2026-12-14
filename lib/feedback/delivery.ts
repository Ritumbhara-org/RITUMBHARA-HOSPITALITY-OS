// What happened to a message after Twilio accepted it. SERVER-ONLY apart from the pure helpers.
//
// Twilio calls /api/whatsapp/status for each change. Callbacks can arrive out of order and more than once, so a
// status only ever moves forward.

import { prisma } from "@/lib/prisma"
import { lockKey, type Tx } from "./store"

export const STATUS_PATH = "/api/whatsapp/status"

type Env = Record<string, string | undefined>

/**
 * The URL given to Twilio, and the one its signature is checked against. TWILIO_STATUS_CALLBACK_URL, or the status
 * path on the same host as TWILIO_WEBHOOK_URL. Empty when neither is usable.
 */
export function statusCallbackUrl(env: Env = process.env): string {
  const own = (env.TWILIO_STATUS_CALLBACK_URL || "").trim()
  if (own) return own
  try {
    return new URL(STATUS_PATH, new URL((env.TWILIO_WEBHOOK_URL || "").trim()).origin).toString()
  } catch {
    return ""
  }
}

/** The callback URL for one send, so a callback can be matched even before the message SID is stored. */
export function statusCallbackFor(sendId: string, env: Env = process.env): string {
  const base = statusCallbackUrl(env)
  if (!base.startsWith("https://")) return ""
  return `${base}${base.includes("?") ? "&" : "?"}send=${encodeURIComponent(sendId)}`
}

// "undelivered" and "failed" outrank "sent", but a later proof of delivery outranks them.
const RANK: Record<string, number> = { accepted: 1, scheduled: 1, queued: 1, sending: 2, sent: 3, undelivered: 4, failed: 4, delivered: 5, read: 6 }

export const isDelivered = (status: string | null | undefined) => status === "delivered" || status === "read"
const isUndelivered = (status: string) => status === "undelivered" || status === "failed"

export interface StatusUpdate {
  messageSid: string
  status: string
  errorCode?: string | null
  sendId?: string | null
}

export async function recordDeliveryStatus(update: StatusUpdate, now: Date = new Date()): Promise<"updated" | "ignored" | "unknown"> {
  const status = update.status.trim().toLowerCase()
  if (!RANK[status]) return "ignored"
  const found = await prisma.feedbackSend.findFirst({
    where: { OR: [{ providerSid: update.messageSid }, ...(update.sendId ? [{ id: update.sendId }] : [])] },
    select: { id: true },
  })
  // Other messages from this number (receipts, OTPs) only get their Inbox entry updated.
  await prisma.whatsAppMessage.updateMany({
    where: { providerMessageId: update.messageSid, direction: "OUTBOUND", status: { notIn: higherThan(status) } },
    data: { status: status.toUpperCase() },
  })
  if (!found) return "unknown"

  return prisma.$transaction(async (tx: Tx) => {
    await lockKey(tx, "feedback-send:" + found.id)
    const send = await tx.feedbackSend.findUnique({ where: { id: found.id }, include: { request: true } })
    if (!send) return "unknown"
    // A callback for a different message than the one stored for this send is not about it.
    if (send.providerSid && send.providerSid !== update.messageSid) return "ignored"
    if (send.deliveryStatus && RANK[status] <= RANK[send.deliveryStatus]) return "ignored"

    const code = update.errorCode ? String(update.errorCode).slice(0, 20) : null
    await tx.feedbackSend.update({
      where: { id: send.id },
      data: {
        providerSid: update.messageSid,
        deliveryStatus: status,
        deliveryErrorCode: isUndelivered(status) ? code : null,
        deliveredAt: isDelivered(status) ? (send.deliveredAt ?? now) : send.deliveredAt,
        statusUpdatedAt: now,
        // It reached Twilio, whatever we recorded when the call timed out.
        ...(isUndelivered(status) ? { status: "FAILED", error: `undelivered: ${code ?? "unknown"}` } : { status: "SENT", error: null }),
      },
    })

    // Only the newest message speaks for the request.
    const newer = await tx.feedbackSend.count({ where: { requestId: send.requestId, sequence: { gt: send.sequence } } })
    if (!newer) {
      if (isUndelivered(status)) {
        await tx.feedbackRequest.updateMany({
          where: { id: send.requestId, status: "AWAITING" },
          data: { status: "FAILED", statusReason: `WhatsApp could not deliver it${code ? ` (Twilio error ${code})` : ""}` },
        })
      } else if (isDelivered(status)) {
        await tx.feedbackRequest.updateMany({
          where: { id: send.requestId, status: "FAILED", statusReason: { startsWith: "WhatsApp could not deliver" } },
          data: { status: "AWAITING", statusReason: null },
        })
        await tx.feedbackRequest.updateMany({ where: { id: send.requestId, status: "AWAITING" }, data: { statusReason: null } })
      }
    }
    return "updated"
  })
}

// Inbox statuses that must not be overwritten by this one.
function higherThan(status: string): string[] {
  return Object.keys(RANK).filter((s) => RANK[s] > RANK[status]).map((s) => s.toUpperCase())
}

/** How a request is shown. "Waiting for guest" only once WhatsApp says the message arrived, or the guest answered. */
export function requestDisplayStatus(request: {
  status: string
  shareRequestedAt: Date | null
  sends: { sequence: number; deliveryStatus: string | null }[]
}): string {
  if (request.status !== "AWAITING") return request.status
  if (request.shareRequestedAt) return "AWAITING"
  const latest = [...request.sends].sort((a, b) => b.sequence - a.sequence)[0]
  return isDelivered(latest?.deliveryStatus) ? "AWAITING" : "UNCONFIRMED"
}
