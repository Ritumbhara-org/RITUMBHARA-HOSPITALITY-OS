// Feedback from the guest portal (/stay/<id>). SERVER-ONLY.
//
// No WhatsApp code is asked for, on purpose: a guest who has left must be able to complain. The booking id in the
// link is the key, so it is accepted only for a stay that is over, once, and the answer says nothing about the
// booking. Whether the sender had proved their number is recorded for staff.

import { z } from "zod"
import { prisma } from "@/lib/prisma"
import { feedbackConfig } from "./config"
import { DAY, checkoutTime } from "./rules"
import { isUniqueViolation, type Tx } from "./store"
import { appendToFeedback } from "./inbound"
import { flagForReview, submissionReasons } from "./review"
import { isUrgent } from "./tickets"

export const portalFeedbackSchema = z.object({
  text: z.string().trim().min(3).max(2000),
  rating: z.number().int().min(1).max(5).nullish(),
})

export type PortalState = "open" | "submitted" | "closed"

const PORTAL_WINDOW_MS = 30 * DAY

export async function portalState(reservationId: string, now: Date = new Date()): Promise<PortalState> {
  const config = feedbackConfig()
  // Only the switch and the start date: the form must work even when WhatsApp or its templates do not.
  if (!config.switchedOn || !config.startAt) return "closed"
  const r = await prisma.reservation.findUnique({ where: { id: reservationId }, include: { feedback: true } })
  if (!r) return "closed"
  if (r.feedback) return "submitted"
  // CONFIRMED too: nothing marks a direct booking as left unless staff do. Those are flagged for review.
  if (r.status !== "CHECKED_OUT" && r.status !== "CHECKED_IN" && r.status !== "CONFIRMED") return "closed"
  const left = checkoutTime(r.checkOut)
  if (r.status !== "CHECKED_OUT" && left > now) return "closed"
  if (left < config.startAt || now.getTime() - left.getTime() > PORTAL_WINDOW_MS) return "closed"
  return "open"
}

export type PortalResult = { ok: true; feedbackId: string } | { ok: false; status: 400 | 409 | 403; error: string }

const ALREADY = "We already have feedback for this stay. If that wasn't you, or you have more to tell us, message us on WhatsApp or call 9503002629."

export async function submitPortalFeedback(
  reservationId: string,
  body: unknown,
  now: Date = new Date(),
  sender: { verified: boolean } = { verified: false },
): Promise<PortalResult> {
  const parsed = portalFeedbackSchema.safeParse(body)
  if (!parsed.success) return { ok: false, status: 400, error: "Please write between 3 and 2000 characters." }
  const state = await portalState(reservationId, now)
  if (state === "submitted") return secondSubmission(reservationId, parsed.data.text, now)
  if (state === "closed") return { ok: false, status: 403, error: "Feedback is not open for this stay." }

  const r = await prisma.reservation.findUnique({ where: { id: reservationId }, include: { guest: true, unit: { include: { property: true } }, feedbackRequest: true } })
  if (!r) return { ok: false, status: 403, error: "Feedback is not open for this stay." }
  const reasons = await submissionReasons(parsed.data.text, r, now)
  try {
    const feedbackId = await prisma.$transaction(async (tx: Tx) => {
      const feedback = await tx.feedback.create({
        data: {
          source: "PORTAL",
          externalId: `portal:${reservationId}`,
          requestId: r.feedbackRequest?.id ?? null,
          reservationId,
          guestId: r.guestId,
          propertyId: r.propertyId,
          text: parsed.data.text,
          rating: parsed.data.rating ?? null,
          senderVerified: sender.verified,
          createdAt: now,
        },
      })
      // Submitting stops reminders: for this stay, and any other request open for the same number and stay.
      await tx.feedbackRequest.updateMany({
        where: { reservationId },
        data: { status: "SUBMITTED", statusReason: "Feedback received", submittedAt: now, nextSendAt: null },
      })
      return feedback.id as string
    })
    await flagForReview(feedbackId, reasons).catch(() => console.error("[Feedback] could not flag", feedbackId))
    return { ok: true, feedbackId }
  } catch (error) {
    if (isUniqueViolation(error)) return { ok: false, status: 409, error: ALREADY }
    throw error
  }
}

/** One feedback per stay. Different words are flagged for staff; a safety or theft report is never dropped. */
async function secondSubmission(reservationId: string, text: string, now: Date): Promise<PortalResult> {
  const refused = { ok: false as const, status: 409 as const, error: ALREADY }
  const existing = await prisma.feedback.findUnique({ where: { reservationId }, select: { id: true, text: true } })
  if (!existing || existing.text === text || existing.text.split("\n").includes(text)) return refused
  // An old link must not keep alerting the team.
  const stayed = await prisma.reservation.findUnique({ where: { id: reservationId }, select: { checkOut: true } })
  if (!stayed || now.getTime() - checkoutTime(stayed.checkOut).getTime() > PORTAL_WINDOW_MS) return refused
  await flagForReview(existing.id, ["SECOND_ATTEMPT"]).catch(() => console.error("[Feedback] could not flag", existing.id))
  if (!isUrgent(text)) return refused
  await appendToFeedback(existing.id, text, true, now)
  return { ok: true, feedbackId: existing.id }
}
