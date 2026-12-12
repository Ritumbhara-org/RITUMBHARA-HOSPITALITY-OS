// Post-checkout feedback scheduler. Call every 15 minutes with "Authorization: Bearer <CRON_SECRET>"
// (cron-job.org). Safe to run twice at once: every send and ticket is claimed in the database first.

import { NextResponse } from "next/server"
import { cronGuard } from "@/lib/auth/cron"
import { runFeedbackJobs } from "@/lib/feedback/jobs"

export const dynamic = "force-dynamic"
export const maxDuration = 60

export async function GET(request: Request) {
  // Vercel Cron / cron-job.org only.
  const denied = cronGuard(request);
  if (denied) return denied;
  try {
    return NextResponse.json({ success: true, ...(await runFeedbackJobs()) })
  } catch (error) {
    console.error("[Feedback Cron] failed:", (error as Error)?.name)
    return NextResponse.json({ success: false, error: "feedback job failed" }, { status: 500 })
  }
}
