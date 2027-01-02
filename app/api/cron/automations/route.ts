// Arrival and checkout messages, ticket deadlines and the reminder about stays nobody has checked out.
// "Authorization: Bearer <CRON_SECRET>". Safe to call often and twice at once. ?dryRun=1 only counts. See docs/automations.md.

import { NextResponse } from "next/server"
import { cronGuard } from "@/lib/auth/cron"
import { runAutomations } from "@/lib/events/cron"

export const dynamic = "force-dynamic"
export const maxDuration = 60

export async function GET(request: Request) {
  // Cron service only.
  const denied = cronGuard(request);
  if (denied) return denied;
  try {
    const run = await runAutomations({ dryRun: new URL(request.url).searchParams.get("dryRun") === "1" })
    // A part that failed is reported as a failure, so the scheduler shows it. The next run tries it again.
    return NextResponse.json({ success: run.status !== "partial", ...run }, { status: run.status === "partial" ? 500 : 200, headers: { "Cache-Control": "no-store" } })
  } catch (error) {
    console.error("[Automations] run failed:", (error as { code?: string })?.code ?? (error as Error)?.name)
    return NextResponse.json({ success: false, error: "automations failed" }, { status: 500 })
  }
}
