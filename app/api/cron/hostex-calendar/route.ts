import { NextResponse, after } from "next/server"
import { cronGuard } from "@/lib/auth/cron"
import { hostexConfigured } from "@/lib/hostex/client"
import { DEFAULT_CALENDAR_DAYS, syncHostexCalendar } from "@/lib/hostex/calendar"
import { notifyAdmin } from "@/lib/notifications/service"
import { syncFailed } from "@/lib/notifications/builders"

// Daily read-only copy of Hostex availability and nightly rates into HostexCalendarDay (see lib/hostex/calendar.ts).
// Never writes to Hostex. ?days=N (1-365, default 90) sets how many nights ahead are copied.
// Requires "Authorization: Bearer <CRON_SECRET>" (Vercel Cron sends it itself).

export const dynamic = "force-dynamic"
export const maxDuration = 60

export async function GET(request: Request) {
  // Cron service only: requires "Authorization: Bearer <CRON_SECRET>".
  const denied = cronGuard(request);
  if (denied) return denied;
  if (!hostexConfigured()) return NextResponse.json({ status: "skipped", reason: "HOSTEX_ACCESS_TOKEN not set" }, { status: 200 })

  const days = Number(new URL(request.url).searchParams.get("days") || DEFAULT_CALENDAR_DAYS) || DEFAULT_CALENDAR_DAYS
  const started = Date.now()
  after(async () => {
    const result = await syncHostexCalendar({ days, deadline: started + 45_000 })
    if (!result.success) await notifyAdmin(syncFailed(`Hostex calendar: ${result.error}`))
    else console.log("[hostex-calendar]", JSON.stringify({ ...result, errors: result.errors.length }))
  })
  return NextResponse.json({ status: "accepted", days, timestamp: new Date().toISOString() }, { status: 200 })
}
