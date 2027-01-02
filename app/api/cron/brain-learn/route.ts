import { NextResponse, after } from "next/server"
import { cronGuard } from "@/lib/auth/cron"
import { learnDaily } from "@/lib/brain/learn-daily"

// Daily, about 9 PM in India: the unit brains read new chats and suggest facts (lib/brain/learn-daily.ts).
// Sends nothing to guests and approves nothing.
// Requires "Authorization: Bearer <CRON_SECRET>" (Vercel Cron sends it itself).

export const dynamic = "force-dynamic"
export const maxDuration = 300

export async function GET(request: Request) {
  // Cron service only: requires "Authorization: Bearer <CRON_SECRET>".
  const denied = cronGuard(request);
  if (denied) return denied;
  if (!process.env.GROQ_API_KEY) return NextResponse.json({ status: "skipped", reason: "GROQ_API_KEY not set" }, { status: 200 })

  const deadline = Date.now() + 240_000
  after(async () => {
    try {
      console.log("[brain-learn]", JSON.stringify(await learnDaily({ deadline })))
    } catch (e) {
      console.error("[brain-learn]", (e as Error)?.name)
    }
  })
  return NextResponse.json({ status: "accepted", timestamp: new Date().toISOString() }, { status: 200 })
}
