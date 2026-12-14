// Guest portal verification, step 2: check the code and set the cookie for this one booking.

import { NextResponse } from "next/server"
import { prisma } from "@/lib/prisma"
import { createStayToken, isPortalOpen, STAY_COOKIE, stayPhone } from "@/lib/guests/portal-auth"
import { json, readJson, sameOrigin } from "@/lib/loyalty/member-api"
import { memberCookieOptions } from "@/lib/loyalty/member-session"
import { verifyOtp } from "@/lib/loyalty/otp"

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!sameOrigin(request)) return json({ error: "forbidden" }, 403)
  const { id } = await params
  const reservation = await prisma.reservation.findUnique({ where: { id }, select: { status: true, checkOut: true } })
  const phone = reservation && isPortalOpen(reservation) ? await stayPhone(id) : null
  if (!phone) return json({ error: "Stay not found" }, 404)
  const body = await readJson(request)
  const v = await verifyOtp({ purpose: "STAY", phone, code: String(body.code ?? "") })
  if (!v.ok) return json({ error: v.error, attemptsLeft: v.attemptsLeft, locked: v.locked }, v.status)
  const session = createStayToken(id, phone)
  if (!session) return json({ error: "Verification isn't available right now." }, 503)
  const res = NextResponse.json({ success: true }, { headers: { "Cache-Control": "no-store" } })
  res.cookies.set(STAY_COOKIE, session.token, memberCookieOptions(session.expiresAt))
  return res
}
