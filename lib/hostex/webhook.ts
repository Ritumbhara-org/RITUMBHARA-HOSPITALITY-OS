// Hostex webhook handling. SERVER-ONLY.
// Hostex sends a flat JSON body: { event, event_id, timestamp, ...fields } with the header
// Hostex-Webhook-Secret-Token. The expected secret is HOSTEX_WEBHOOK_SECRET if set, otherwise the secret Hostex returned
// when the OS registered its own webhook (ensureHostexWebhook, stored in HostexWebhookRegistration).

import { createHmac, timingSafeEqual } from "node:crypto"
import { prisma } from "@/lib/prisma"
import { notifyAdmin } from "@/lib/notifications/service"
import { syncFailed } from "@/lib/notifications/builders"
import { syncHostexConversation, syncHostexReservationByCode } from "./sync"
import { createWebhook, hostexConfigured } from "./client"
import { refreshAvailability, refreshListingPrices } from "./calendar-live"

function digest(v: string): Buffer {
  return createHmac("sha256", "hostex-webhook-compare").update(v).digest()
}

export function webhookSecret(env: Record<string, string | undefined> = process.env): string | null {
  const s = String(env.HOSTEX_WEBHOOK_SECRET || "").trim()
  return s.length >= 8 ? s : null
}

export const HOSTEX_WEBHOOK_PATH = "/api/hostex/webhook"

/** Public URL Hostex should call. HOSTEX_WEBHOOK_URL wins, then NEXT_PUBLIC_APP_URL, then the production domain. */
export function webhookUrl(env: Record<string, string | undefined> = process.env): string {
  const explicit = String(env.HOSTEX_WEBHOOK_URL || "").trim()
  if (explicit) return explicit
  const base = String(env.NEXT_PUBLIC_APP_URL || "https://ritumbhara-hospitality-os-q6er.vercel.app").trim().replace(/\/+$/, "")
  return base + HOSTEX_WEBHOOK_PATH
}

let cached: { secret: string | null; at: number } | null = null
const CACHE_MS = 60_000

/** The secret incoming webhooks must carry: the env var if set, else the stored registration (cached for a minute). */
export async function resolveWebhookSecret(): Promise<string | null> {
  const fromEnv = webhookSecret()
  if (fromEnv) return fromEnv
  if (cached && Date.now() - cached.at < CACHE_MS) return cached.secret
  let secret: string | null = null
  try {
    const row = await prisma.hostexWebhookRegistration.findUnique({ where: { id: "default" } })
    secret = row && row.secretToken.length >= 8 ? row.secretToken : null
  } catch {
    secret = null // table missing: fail closed
  }
  cached = { secret, at: Date.now() }
  return secret
}

/**
 * Registers the OS webhook with Hostex through the API once, and stores the secret Hostex returns.
 * Skipped when HOSTEX_WEBHOOK_SECRET is set (webhook managed by hand) or a registration already exists.
 * Never throws; returns what happened.
 */
export async function ensureHostexWebhook(): Promise<"env_secret" | "not_configured" | "exists" | "registered" | "error"> {
  if (webhookSecret()) return "env_secret"
  if (!hostexConfigured()) return "not_configured"
  try {
    const existing = await prisma.hostexWebhookRegistration.findUnique({ where: { id: "default" } })
    if (existing) return "exists"
    const url = webhookUrl()
    const created = await createWebhook(url)
    await prisma.hostexWebhookRegistration.create({
      data: { id: "default", webhookId: created.id, url, secretToken: created.secret_token },
    })
    cached = null
    console.log("[hostex-webhook] registered webhook", created.id, url)
    return "registered"
  } catch (err: any) {
    console.error("[hostex-webhook] registration failed:", err?.message)
    await notifyAdmin(syncFailed(`Hostex: could not register the webhook (${String(err?.message || "unknown error").slice(0, 160)}). Bookings still sync every run; real-time updates are off.`)).catch(() => {})
    return "error"
  }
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
      // Calendar: nights opened/closed, or prices pushed to a channel. Values are read again from Hostex.
      case "property_availability_updated": {
        const dates = (Array.isArray(e.availabilities) ? e.availabilities : []).map((a) => String((a as { date?: unknown } | null)?.date ?? ""))
        return `availability_${await refreshAvailability(Number(e.property_id), dates)}`
      }
      case "listing_calendar_updated":
        return `prices_${await refreshListingPrices(String(e.channel_type ?? ""), String(e.listing_id ?? ""), String(e.start_date ?? ""), String(e.end_date ?? ""))}`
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
