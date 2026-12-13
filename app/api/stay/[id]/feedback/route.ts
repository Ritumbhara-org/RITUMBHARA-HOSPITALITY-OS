// Guest portal feedback. Public on purpose: no WhatsApp code (see lib/feedback/portal.ts). Nothing is sent back to
// the guest but "received" or why not.

import { NextResponse, after } from "next/server"
import { stayViewer } from "@/lib/guests/portal-auth"
import { allowFeedbackAttempt } from "@/lib/feedback/limit"
import { submitPortalFeedback } from "@/lib/feedback/portal"
import { processFeedback } from "@/lib/feedback/process"
import { clientIp, sameOrigin } from "@/lib/loyalty/member-api"

export const maxDuration = 60

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!sameOrigin(request)) return NextResponse.json({ error: "forbidden" }, { status: 403 })
  try {
    const { id } = await params
    if (id.length > 64) return NextResponse.json({ error: "Feedback is not open for this stay." }, { status: 403 })
    const verified = Boolean(await stayViewer(id).catch(() => null))
    if (!(await allowFeedbackAttempt(clientIp(request), id, verified))) {
      return NextResponse.json({ error: "Too many tries. Please wait an hour, or call us on 9503002629." }, { status: 429 })
    }
    const body = await request.json().catch(() => null)
    const result = await submitPortalFeedback(id, body, new Date(), { verified })
    if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status })
    after(() => processFeedback(result.feedbackId))
    return NextResponse.json({ success: true })
  } catch (error) {
    console.error("[Portal Feedback] failed:", (error as Error)?.name)
    return NextResponse.json({ error: "Something went wrong. Please try again, or call us on 9503002629." }, { status: 500 })
  }
}
