// Twilio message status callback (queued, sent, delivered, undelivered, ...). Public, but every request must carry
// a valid X-Twilio-Signature for TWILIO_STATUS_CALLBACK_URL (or its default), in every signature mode.

import { NextResponse } from "next/server"
import { recordDeliveryStatus, statusCallbackUrl } from "@/lib/feedback/delivery"
import { recordArrivalDelivery } from "@/lib/guests/arrival-wifi-job"
import { verifyTwilioSignature } from "@/lib/twilio/signature"

export const dynamic = "force-dynamic"

export async function POST(req: Request) {
  const params = new URLSearchParams(await req.text())
  const base = statusCallbackUrl()
  // Twilio signs the exact URL it called, including this send's query string.
  const query = new URL(req.url).search
  const url = query && base && !base.includes("?") ? base + query : base
  const signature = verifyTwilioSignature(
    { signature: req.headers.get("x-twilio-signature"), params },
    { ...process.env, TWILIO_WEBHOOK_URL: url },
  )
  if (signature !== "VALID") return new NextResponse("Forbidden", { status: 403 })

  const messageSid = params.get("MessageSid")
  const status = params.get("MessageStatus")
  if (!messageSid || !status) return new NextResponse("Bad request", { status: 400 })

  try {
    const sendId = new URL(req.url).searchParams.get("send")
    const result = await recordDeliveryStatus({ messageSid, status, errorCode: params.get("ErrorCode"), sendId })
    if (result === "unknown") await recordArrivalDelivery({ messageSid, status, sendId })
  } catch {
    console.error("[Twilio Status] could not record a delivery status")
    return new NextResponse("Error", { status: 500 })
  }
  return new NextResponse(null, { status: 204 })
}
