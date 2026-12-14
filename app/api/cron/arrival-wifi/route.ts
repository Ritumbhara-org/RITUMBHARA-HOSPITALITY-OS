// Arrival-day Wi-Fi message. Call every 15 minutes with "Authorization: Bearer <CRON_SECRET>" (cron-job.org).
// Does nothing outside 10:00-20:00 IST or until ARRIVAL_WIFI_ENABLED is set. Safe to run twice at once.

import { NextResponse } from "next/server"
import { cronGuard } from "@/lib/auth/cron"
import { runArrivalWifi } from "@/lib/guests/arrival-wifi-job"

export const dynamic = "force-dynamic"
export const maxDuration = 60

export async function GET(request: Request) {
  // cron-job.org only.
  const denied = cronGuard(request);
  if (denied) return denied;
  try {
    return NextResponse.json({ success: true, ...(await runArrivalWifi()) })
  } catch (error) {
    console.error("[Arrival Wi-Fi Cron] failed:", (error as Error)?.name)
    return NextResponse.json({ success: false, error: "arrival wifi job failed" }, { status: 500 })
  }
}
