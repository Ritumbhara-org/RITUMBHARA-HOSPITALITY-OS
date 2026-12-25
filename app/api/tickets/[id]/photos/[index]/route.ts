import { NextResponse } from "next/server"
import { prisma } from "@/lib/prisma"
import { adminApiGuard } from "@/lib/auth/guard"
import { isTwilioMedia, photoLinks } from "@/lib/tickets/photos"

const MAX_BYTES = 16 * 1024 * 1024
const IMAGES = ["image/jpeg", "image/png", "image/webp"]

const refuse = (status: number) => NextResponse.json({ success: false, error: "photo_unavailable" }, { status, headers: { "Cache-Control": "no-store" } })

/** One staff photo of a ticket, for a signed-in admin. */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string; index: string }> }) {
  const denied = await adminApiGuard()
  if (denied) return denied

  const { id, index } = await params
  if (!/^\d{1,2}$/.test(index)) return refuse(404)
  const ticket = await prisma.ticket.findUnique({ where: { id }, select: { attachments: true } })
  const link = photoLinks(ticket?.attachments)[Number(index)]
  if (!link || !isTwilioMedia(link)) return refuse(404)

  const sid = process.env.TWILIO_ACCOUNT_SID
  const token = process.env.TWILIO_AUTH_TOKEN
  if (!sid || !token) return refuse(503)
  try {
    // Twilio redirects to its file store. fetch drops the credentials when the host changes.
    const res = await fetch(link, {
      headers: { Authorization: "Basic " + Buffer.from(`${sid}:${token}`).toString("base64") },
      cache: "no-store",
      signal: AbortSignal.timeout(10000),
    })
    const type = (res.headers.get("content-type") || "").split(";")[0].trim().toLowerCase()
    if (!res.ok || !IMAGES.includes(type) || Number(res.headers.get("content-length") || 0) > MAX_BYTES) return refuse(502)
    const data = await res.arrayBuffer()
    if (!data.byteLength || data.byteLength > MAX_BYTES) return refuse(502)
    return new NextResponse(data, { headers: { "Content-Type": type, "Cache-Control": "private, max-age=3600", "X-Content-Type-Options": "nosniff" } })
  } catch (error) {
    console.error("[Ticket photo]", (error as Error)?.name)
    return refuse(502)
  }
}
