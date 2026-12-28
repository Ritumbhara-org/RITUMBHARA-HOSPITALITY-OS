import { NextResponse } from "next/server"
import { cronGuard } from "@/lib/auth/cron"
import { runMonthlyAudit } from "@/lib/audits/monthly"
import { runWebsiteSeoAudit } from "@/lib/audits/seo"

// Monthly SEO audit of the website, recorded in the Implementation Log Sheet (docs/monthly-audits.md).
// vercel.json calls it on the 1st, 2nd and 3rd; once a month is recorded, later calls do nothing.

export const dynamic = "force-dynamic"
export const maxDuration = 120 // audit (<= 60 s), then the Google Sheet

export async function GET(request: Request) {
  // Cron service only: requires "Authorization: Bearer <CRON_SECRET>".
  const denied = cronGuard(request);
  if (denied) return denied;
  try {
    const result = await runMonthlyAudit("SEO", runWebsiteSeoAudit)
    const ok = result.status !== "failed"
    return NextResponse.json({ success: ok, ...result }, { status: ok ? 200 : 500, headers: { "Cache-Control": "no-store" } })
  } catch (error) {
    console.error("[seo-audit cron]", error)
    return NextResponse.json({ success: false, error: "seo_audit_failed" }, { status: 500, headers: { "Cache-Control": "no-store" } })
  }
}
