import { NextResponse, after } from "next/server"
import { cronGuard } from "@/lib/auth/cron"
import { hostexConfigured } from "@/lib/hostex/client"
import { syncHostexReservations } from "@/lib/hostex/sync"
import { ensureHostexWebhook } from "@/lib/hostex/webhook"
import { notifyAdmin } from "@/lib/notifications/service"
import { syncFailed } from "@/lib/notifications/builders"

// Safety net for the Hostex webhook: re-pulls the newest bookings and cancellations so a dropped webhook is
// caught within one run. Call it every 15-30 minutes from cron-job.org with "Authorization: Bearer <CRON_SECRET>".
// ?pages=N (max 20) pulls N x 100 bookings: use ?pages=5 once for the first backfill.
// Each run also registers the OS webhook with Hostex if it is not registered yet (see ensureHostexWebhook).

export const dynamic = "force-dynamic"
export const maxDuration = 60

export async function GET(request: Request) {
  // Cron service only: requires "Authorization: Bearer <CRON_SECRET>".
  const denied = cronGuard(request);
  if (denied) return denied;
  if (!hostexConfigured()) return NextResponse.json({ status: "skipped", reason: "HOSTEX_ACCESS_TOKEN not set" }, { status: 200 })

  const pages = Number(new URL(request.url).searchParams.get("pages") || "1") || 1
  after(async () => {
    const webhook = await ensureHostexWebhook()
    if (webhook === "registered") console.log("[hostex-sync] webhook registered with Hostex")
    const result = await syncHostexReservations({ pages })
    if (!result.success) await notifyAdmin(syncFailed(`Hostex: ${result.error}`))
    else console.log("[hostex-sync]", JSON.stringify(result.counts), result.errors.length ? `${result.errors.length} errors` : "")
  })
  return NextResponse.json({ status: "accepted", pages, timestamp: new Date().toISOString() }, { status: 200 })
}
