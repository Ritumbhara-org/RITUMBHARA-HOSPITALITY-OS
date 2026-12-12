// Guest portal feedback. Public like the rest of /api/stay/<id>.

import { NextResponse, after } from "next/server"
import { submitPortalFeedback } from "@/lib/feedback/portal"
import { processFeedback } from "@/lib/feedback/process"

export const maxDuration = 60

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params
    const body = await request.json().catch(() => null)
    const result = await submitPortalFeedback(id, body)
    if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status })
    after(() => processFeedback(result.feedbackId))
    return NextResponse.json({ success: true })
  } catch (error) {
    console.error("[Portal Feedback] failed:", (error as Error)?.name)
    return NextResponse.json({ error: "Internal Server Error" }, { status: 500 })
  }
}
