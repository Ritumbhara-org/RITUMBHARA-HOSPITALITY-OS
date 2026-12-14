// Proof that the person on /stay/<booking id> holds the phone on that booking. SERVER-ONLY.
//
// The link alone proves nothing: it gets forwarded. A WhatsApp code to the booking's number sets a short signed
// cookie for that one booking. A member already signed in with the same number counts too (same kind of code).

import { createHmac, timingSafeEqual } from "node:crypto"
import { cookies } from "next/headers"
import { prisma } from "@/lib/prisma"
import { checkoutTime } from "@/lib/feedback/rules"
import { getMemberSession } from "@/lib/loyalty/member-session"
import { isValidMemberPhone } from "@/lib/loyalty/rules"
import { normalizePhoneNumber } from "@/lib/utils/phone"

export const STAY_COOKIE = "rb_stay_session"
export const STAY_SESSION_TTL_SECONDS = 12 * 60 * 60
/** How long after checkout the portal still takes codes, requests and chat. */
const AFTER_CHECKOUT_MS = 30 * 24 * 60 * 60 * 1000

function key(env = process.env): Buffer | null {
  const own = String(env.MEMBER_SESSION_SECRET || "")
  const admin = String(env.ADMIN_SESSION_SECRET || "")
  const base = own.length >= 32 ? own : admin.length >= 32 ? admin : ""
  return base ? createHmac("sha256", base).update("ritumbhara-stay-session-v1").digest() : null
}

export const staySessionConfigured = () => key() !== null

export function createStayToken(reservationId: string, phone: string, nowMs = Date.now()): { token: string; expiresAt: Date } | null {
  const k = key()
  if (!k) return null
  const exp = Math.floor(nowMs / 1000) + STAY_SESSION_TTL_SECONDS
  const body = Buffer.from(JSON.stringify({ v: 1, rid: reservationId, ph: phone, exp })).toString("base64url")
  return { token: body + "." + createHmac("sha256", k).update(body).digest("base64url"), expiresAt: new Date(exp * 1000) }
}

/** The number this token proves for this booking, or null. */
export function readStayToken(token: string | undefined | null, reservationId: string, nowMs = Date.now()): string | null {
  const k = key()
  if (!k || !token || token.length > 1024) return null
  const [body, mac, extra] = token.split(".")
  if (!body || !mac || extra !== undefined) return null
  const given = Buffer.from(mac, "base64url")
  const expected = createHmac("sha256", k).update(body).digest()
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null
  try {
    const p = JSON.parse(Buffer.from(body, "base64url").toString("utf8"))
    if (p?.v !== 1 || p.rid !== reservationId || typeof p.ph !== "string" || !(p.exp * 1000 > nowMs)) return null
    return p.ph
  } catch {
    return null
  }
}

/** The booking's number, when a code can be sent to it. */
export async function stayPhone(reservationId: string): Promise<string | null> {
  const r = await prisma.reservation.findUnique({ where: { id: reservationId }, select: { guest: { select: { phone: true } } } })
  const phone = normalizePhoneNumber(r?.guest.phone || "")
  return isValidMemberPhone(phone) ? phone : null
}

/** The verified number of this viewer for this booking, or null. */
export async function stayViewer(reservationId: string): Promise<string | null> {
  const phone = await stayPhone(reservationId)
  if (!phone) return null
  const store = await cookies()
  if (readStayToken(store.get(STAY_COOKIE)?.value, reservationId) === phone) return phone
  const member = await getMemberSession().catch(() => null)
  return member && normalizePhoneNumber(member.phone) === phone ? phone : null
}

/** Not cancelled, and not long over. */
export function isPortalOpen(r: { status: string; checkOut: Date }, now: Date = new Date()): boolean {
  return r.status !== "CANCELLED" && checkoutTime(r.checkOut).getTime() + AFTER_CHECKOUT_MS >= now.getTime()
}
