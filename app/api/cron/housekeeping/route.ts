// Cleaning tasks for checkouts. Call every 15 minutes with "Authorization: Bearer <CRON_SECRET>".
// Does nothing until HOUSEKEEPING_START_AT is set. Safe to run twice at once. Sends no messages.
// Not in vercel.json yet: nothing calls it until a schedule is added.

import { NextResponse } from "next/server"
import { cronGuard } from "@/lib/auth/cron"
import { sweepCheckoutTasks } from "@/lib/housekeeping/checkout-tasks"

export const dynamic = "force-dynamic"
export const maxDuration = 60

export async function GET(request: Request) {
  // Cron service only.
  const denied = cronGuard(request);
  if (denied) return denied;
  try {
    return NextResponse.json({ success: true, ...(await sweepCheckoutTasks()) })
  } catch (error) {
    console.error("[Housekeeping Cron] failed:", (error as Error)?.name)
    return NextResponse.json({ success: false, error: "housekeeping job failed" }, { status: 500 })
  }
}
