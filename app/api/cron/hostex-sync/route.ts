import { NextResponse, after } from "next/server"
import { cronGuard } from "@/lib/auth/cron"
import { copyRecentFromHostex } from "@/lib/analytics/expenses"
import { fillMissingFacts } from "@/lib/analytics/facts"
import { hostexConfigured } from "@/lib/hostex/client"
import { syncHostexReservations, syncRecentHostexConversations } from "@/lib/hostex/sync"
import { ensureHostexWebhook } from "@/lib/hostex/webhook"
import { notifyAdmin } from "@/lib/notifications/service"
import { syncFailed } from "@/lib/notifications/builders"

// Safety net for the Hostex webhook: re-pulls the newest bookings and cancellations so a dropped webhook is
// caught within one run. Call it every 15-30 minutes from cron-job.org with "Authorization: Bearer <CRON_SECRET>".
// ?pages=N (max 20) pulls N x 100 bookings. ?conversations=N (max 100, default 30) copies the newest guest chats
// into the inbox. Both stop before the 60 s function limit, so a run always finishes and writes its SyncLog.
// Each run also registers the OS webhook with Hostex if it is not registered yet (see ensureHostexWebhook).

export const dynamic = "force-dynamic"
export const maxDuration = 60

export async function GET(request: Request) {
  // Cron service only: requires "Authorization: Bearer <CRON_SECRET>".
  const denied = cronGuard(request);
  if (denied) return denied;
  if (!hostexConfigured()) return NextResponse.json({ status: "skipped", reason: "HOSTEX_ACCESS_TOKEN not set" }, { status: 200 })

  const params = new URL(request.url).searchParams
  const pages = Number(params.get("pages") || "1") || 1
  const conversations = Number(params.get("conversations") || "30") || 30
  const started = Date.now()
  after(async () => {
    const webhook = await ensureHostexWebhook()
    if (webhook === "registered") console.log("[hostex-sync] webhook registered with Hostex")
    const result = await syncHostexReservations({ pages, deadline: started + 30_000 })
    if (!result.success) await notifyAdmin(syncFailed(`Hostex: ${result.error}`))
    else console.log("[hostex-sync]", JSON.stringify(result.counts), result.errors.length ? `${result.errors.length} errors` : "")
    await copyRecentFromHostex()
    // Commission and booking dates for older bookings, a little more each run until none are missing.
    await fillMissingFacts(started + 38_000)
    try {
      const inbox = await syncRecentHostexConversations({ limit: conversations, deadline: started + 50_000 })
      console.log("[hostex-sync] inbox", JSON.stringify({ ...inbox, errors: inbox.errors.length }))
    } catch (e: any) {
      console.error("[hostex-sync] inbox sync failed:", e?.message ?? e)
    }
  })
  return NextResponse.json({ status: "accepted", pages, timestamp: new Date().toISOString() }, { status: 200 })
}
