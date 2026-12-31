import { NextResponse, after } from "next/server"
import { autoReply } from "@/lib/brain/auto"
import { handleHostexEvent, parseHostexEvent, resolveWebhookSecret, verifyHostexSecret } from "@/lib/hostex/webhook"

// Hostex -> OS real-time webhook (bookings, cancellations, guest messages).
// Fail closed: with no secret (HOSTEX_WEBHOOK_SECRET or the OS-registered webhook's stored secret) every request is refused (503).
// Hostex waits at most 5 s and never redelivers, so we answer 200 at once and do the work after the response.
// Note: 404/410 count as failures at Hostex (410 deletes the webhook), so never return those here.

export const dynamic = "force-dynamic"
// An automatic reply waits 45 seconds first, so the team or the guest can write.
export const maxDuration = 120

const MAX_BODY_BYTES = 64 * 1024

export async function POST(req: Request) {
  const secret = await resolveWebhookSecret()
  if (!secret) return NextResponse.json({ error: "not_configured" }, { status: 503 })

  if (!verifyHostexSecret(req.headers.get("hostex-webhook-secret-token"), secret)) {
    console.warn("[hostex-webhook] secret_rejected")
    return new Response(null, { status: 401 })
  }

  const declared = Number(req.headers.get("content-length") || "0")
  if (declared > MAX_BODY_BYTES) return new Response(null, { status: 413 })
  const raw = await req.text()
  if (raw.length > MAX_BODY_BYTES) return new Response(null, { status: 413 })

  const event = parseHostexEvent(raw)
  if (!event) return new Response(null, { status: 400 })

  after(async () => {
    const result = await handleHostexEvent(event)
    console.log("[hostex-webhook]", event.event, event.event_id ?? "", result)
    if (result === "message_synced") console.log("[auto-reply]", await autoReply(String(event.conversation_id)))
  })
  return new Response("OK", { status: 200, headers: { "Cache-Control": "no-store" } })
}
