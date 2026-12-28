import { NextResponse } from "next/server"
import { checkCronAuth } from "@/lib/auth/cron"
import { AuditError } from "@/lib/audits/log-writer"
import { isFailureRecorded, monthlyAuditStatus, runMonthlyAudit } from "@/lib/audits/monthly"
import { uxOutcome, uxResultSchema } from "@/lib/audits/ux"

// The monthly UX audit, run by GitHub Actions in website-ux-conversion-agent (docs/monthly-audits.md).
//   GET  - is this month already recorded?
//   POST - record a result, or a failure
// Machine-only: "Authorization: Bearer <UX_AUDIT_SECRET>". It has its own secret so that GitHub never holds CRON_SECRET.

export const dynamic = "force-dynamic"
export const maxDuration = 60

const MAX_BODY_CHARS = 200_000
const MAX_AUDIT_MS = 60 * 60 * 1000

const reply = (body: Record<string, unknown>, status = 200) => NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } })

function guard(request: Request): NextResponse | null {
  // Same rules as the cron secret: constant-time, at least 16 characters, refused when it is not set.
  const auth = checkCronAuth(request.headers.get("authorization"), { CRON_SECRET: process.env.UX_AUDIT_SECRET })
  if (auth.ok) return null
  return reply({ success: false, error: auth.status === 503 ? "not_configured" : "unauthorized" }, auth.status)
}

export async function GET(request: Request) {
  const denied = guard(request)
  if (denied) return denied
  try {
    return reply({ success: true, ...(await monthlyAuditStatus("UX")) })
  } catch (error) {
    console.error("[ux-audit] could not read the log:", (error as Error)?.name)
    return reply({ success: false, error: "log_unavailable" }, 500)
  }
}

export async function POST(request: Request) {
  const denied = guard(request)
  if (denied) return denied
  let body: unknown
  try {
    const text = await request.text()
    if (text.length > MAX_BODY_CHARS) return reply({ success: false, error: "too_large" }, 413)
    body = JSON.parse(text)
  } catch {
    return reply({ success: false, error: "invalid_json" }, 400)
  }
  const parsed = uxResultSchema.safeParse(body)
  if (!parsed.success) {
    return reply({ success: false, error: "invalid_result", fields: parsed.error.issues.slice(0, 5).map((i) => i.path.join(".")) }, 400)
  }

  const sent = parsed.data
  const age = Date.now() - Date.parse(sent.startedAt)
  // The runner's clock is only trusted when it makes sense.
  const startedAt = age >= 0 && age <= MAX_AUDIT_MS ? new Date(sent.startedAt) : undefined
  try {
    if (!sent.ok && startedAt && (await isFailureRecorded("UX", startedAt))) return reply({ success: true, status: "already_recorded" })
    const result = await runMonthlyAudit(
      "UX",
      async () => {
        if (!sent.ok) throw new AuditError(sent.error)
        return uxOutcome(sent)
      },
      { startedAt },
    )
    if (result.status === "busy") return reply({ success: false, ...result }, 409)
    // A failure that was reported to us has been handled. A failure to save a result has not.
    const ok = result.status !== "failed" || !sent.ok
    return reply({ success: ok, ...result }, ok ? 200 : 500)
  } catch (error) {
    console.error("[ux-audit]", error)
    return reply({ success: false, error: "ux_audit_failed" }, 500)
  }
}
