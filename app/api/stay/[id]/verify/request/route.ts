// Guest portal verification, step 1: a 6-digit code to the number on the booking. The caller never chooses the number.

import { prisma } from "@/lib/prisma"
import { isPortalOpen, stayPhone, staySessionConfigured } from "@/lib/guests/portal-auth"
import { clientIp, json, sameOrigin } from "@/lib/loyalty/member-api"
import { sendOtpMessage } from "@/lib/loyalty/notify"
import { issueOtp, OTP_TTL_MS } from "@/lib/loyalty/otp"
import { maskMemberPhone } from "@/lib/loyalty/rules"

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!sameOrigin(request)) return json({ error: "forbidden" }, 403)
  if (!staySessionConfigured()) return json({ error: "Verification isn't available right now." }, 503)
  const { id } = await params
  const reservation = await prisma.reservation.findUnique({ where: { id }, select: { status: true, checkOut: true } })
  if (!reservation || !isPortalOpen(reservation)) return json({ error: "Stay not found" }, 404)
  const phone = await stayPhone(id)
  if (!phone) return json({ error: "There is no valid mobile number on this booking. Please ask our team." }, 409)
  const otp = await issueOtp({ purpose: "STAY", phone, ip: clientIp(request) })
  if (!otp.ok) return json({ error: otp.error, retryAfter: otp.retryAfter }, otp.status)
  const sent = await sendOtpMessage(phone, otp.code, "STAY")
  if (!sent.ok) return json({ error: "We couldn't send the code on WhatsApp. Please try again in a minute." }, 502)
  return json({ sent: true, sentTo: maskMemberPhone(phone), expiresInSeconds: OTP_TTL_MS / 1000 })
}
