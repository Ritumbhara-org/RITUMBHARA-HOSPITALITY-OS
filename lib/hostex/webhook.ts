// Hostex webhook handling. SERVER-ONLY.
// Hostex sends a flat JSON body: { event, event_id, timestamp, ...fields } with the header
// Hostex-Webhook-Secret-Token, which must equal HOSTEX_WEBHOOK_SECRET (the secret shown when the webhook was created).

import { createHmac, timingSafeEqual } from "node:crypto"
import { prisma } from "@/lib/prisma"
import { notifyAdmin } from "@/lib/notifications/service"
import { syncFailed } from "@/lib/notifications/builders"
import { syncHostexConversation, syncHostexReservationByCode } from "./sync"

function digest(v: string): Buffer {
  return createHmac("sha256", "hostex-webhook-compare").update(v).digest()
}

export function webhookSecret(env: Record<string, string | undefined> = process.env): string | null {
  const s = String(env.HOSTEX_WEBHOOK_SECRET || "").trim()
  return s.length >= 8 ? s : null
}

/** Constant-time check of the Hostex-Webhook-Secret-Token header. */
export function verifyHostexSecret(header: string | null | undefined, secret: string): boolean {
  if (!header) return false
  return timingSafeEqual(digest(header.trim()), digest(secret))
}

export interface HostexEvent {
  event: string
  event_id?: string
  timestamp?: string
  reservation_code?: string
  conversation_id?: string
  [k: string]: unknown
}

export function parseHostexEvent(raw: string): HostexEvent | null {
  try {
    const body = JSON.parse(raw)
    if (!body || typeof body !== "object" || typeof body.event !== "string") return null
    return body as HostexEvent
  } catch {
    return null
  }
}

/** Records the event id; false if this delivery was already handled (Hostex can send duplicates). */
async function firstDelivery(e: HostexEvent): Promise<boolean> {
  if (!e.event_id) return true
  try {
    await prisma.hostexWebhookEvent.create({ data: { eventId: String(e.event_id).slice(0, 64), event: e.event.slice(0, 60) } })
    return true
  } catch (err) {
    if ((err as { code?: string } | null)?.code === "P2002") return false
    return true // table missing etc.: still process; upserts are idempotent
  }
}

/** Processes one event (after the HTTP 200 has been sent). Unknown events are ignored. */
export async function handleHostexEvent(e: HostexEvent): Promise<string> {
  if (!(await firstDelivery(e))) return "duplicate"
  try {
    switch (e.event) {
      case "reservation_created":
      case "reservation_updated":
      case "reservation_cancelled":
        if (!e.reservation_code) return "no_code"
        return String(await syncHostexReservationByCode(String(e.reservation_code)))
      case "message_created":
        if (!e.conversation_id) return "no_conversation"
        await syncHostexConversation(String(e.conversation_id))
        return "message_synced"
      case "authorization_revoked":
        await notifyAdmin(syncFailed("Hostex access was revoked. Create a new Hostex API token and update HOSTEX_ACCESS_TOKEN."))
        return "revoked"
      default:
        return "ignored"
    }
  } catch (err: any) {
    console.error("[hostex-webhook] processing failed:", e.event, err?.message)
    return "error"
  }
}
