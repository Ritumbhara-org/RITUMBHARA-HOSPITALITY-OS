// Which feedback a person should look at before acting on it. SERVER-ONLY.
//
// A flag never blocks or hides anything: the feedback is saved and a complaint still raises its ticket. The checks
// are simple patterns and will miss things; they are a prompt to look, not proof.

import { prisma } from "@/lib/prisma"
import { holdsSecret, roomSecrets } from "@/lib/guests/redact"
import { notifyAdmin } from "@/lib/notifications/service"
import { feedbackNeedsReview } from "@/lib/notifications/builders"
import { DAY, feedbackPhone } from "./rules"
import type { ReviewReason } from "./review-reasons"

const LINK = /(https?:\/\/|www\.)\S+/i
const PAYMENT =
  /\b(upi|ifsc|bank\s+(account|details|transfer)|account\s+(number|no\b)|g\s?pay|google\s*pay|phone\s?pe|paytm|send\s+(me\s+)?(the\s+|my\s+)?(money|refund)|pay\s+me)\b|[\w.-]+@(ok\w+|ybl|ibl|axl|upi|paytm)\b/i
const ASKS_FOR_ACCESS =
  /\b(send|share|give|tell|what'?s|what\s+is)\b.{0,30}\b(door|gate|wi-?fi|lock|access|entry)\b.{0,15}\b(code|password|pin)\b/i

interface Booking {
  id: string
  status: string
  guestId: string
  guest: { name: string; phone: string }
  unit: Parameters<typeof roomSecrets>[0]
}

export async function submissionReasons(text: string, booking: Booking, now: Date): Promise<ReviewReason[]> {
  const reasons: ReviewReason[] = []
  if (LINK.test(text)) reasons.push("LINK")
  if (PAYMENT.test(text)) reasons.push("PAYMENT")
  if (ASKS_FOR_ACCESS.test(text) || holdsSecret(text, roomSecrets(booking.unit))) reasons.push("ACCESS_DETAILS")
  if (text.length >= 30) {
    const copy = await prisma.feedback.findFirst({
      where: { text: { equals: text, mode: "insensitive" }, reservationId: { not: booking.id }, createdAt: { gte: new Date(now.getTime() - 30 * DAY) } },
      select: { id: true },
    })
    if (copy) reasons.push("REPEATED_TEXT")
  }
  const shared = await prisma.guest.findFirst({
    where: { phone: booking.guest.phone, id: { not: booking.guestId }, NOT: { name: { equals: booking.guest.name, mode: "insensitive" } } },
    select: { id: true },
  })
  if (!feedbackPhone(booking.guest.phone) || shared) reasons.push("IDENTITY")
  // Nobody marked this booking as arrived or left, so the stay may not have happened.
  if (booking.status === "CONFIRMED") reasons.push("BOOKING_OPEN")
  return reasons
}

/** Adds reasons and tells the team, once per new reason. Never throws into the caller's work. */
export async function flagForReview(feedbackId: string, reasons: ReviewReason[]): Promise<boolean> {
  let added = false
  for (const reason of reasons) {
    const result = await prisma.feedback.updateMany({
      where: { id: feedbackId, NOT: { reviewReasons: { has: reason } } },
      data: { reviewReasons: { push: reason }, reviewedAt: null, reviewedBy: null },
    })
    added = added || result.count > 0
  }
  if (!added) return false
  await alertReview(feedbackId)
  return true
}

/** Puts "Feedback to review" in the admin bell. */
export async function alertReview(feedbackId: string): Promise<void> {
  const f = await prisma.feedback.findUnique({ where: { id: feedbackId }, select: { propertyId: true, property: { select: { name: true } } } })
  if (f) await notifyAdmin(feedbackNeedsReview({ feedbackId, propertyName: f.property.name, propertyId: f.propertyId }))
}
