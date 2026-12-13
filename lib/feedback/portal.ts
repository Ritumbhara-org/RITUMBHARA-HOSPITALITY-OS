// Feedback from the guest portal (/stay/<id>). SERVER-ONLY.
//
// No WhatsApp code is asked for, on purpose: a guest who has left must be able to complain. The booking id in the
// link is the key, so it is accepted only for a stay that is over, and the answer says nothing about the booking.
// Whether the sender had proved their number is recorded for staff. Someone else with the link may have written
// first, so nothing later is refused or thrown away: it is kept as an update (updates.ts).

import { z } from "zod"
import { prisma } from "@/lib/prisma"
import { feedbackConfig } from "./config"
import { DAY, checkoutTime } from "./rules"
import { isUniqueViolation, type Tx } from "./store"
import { flagForReview, submissionReasons } from "./review"
import { recordUpdate } from "./updates"

export const portalFeedbackSchema = z.object({
  text: z.string().trim().min(3).max(2000),
  rating: z.number().int().min(1).max(5).nullish(),
  kind: z.enum(["addition", "correction"]).nullish(),
})

export type PortalState = "open" | "submitted" | "closed"

const PORTAL_WINDOW_MS = 30 * DAY

export async function portalState(reservationId: string, now: Date = new Date()): Promise<PortalState> {
  const config = feedbackConfig()
  // Only the switch and the start date: the form must work even when WhatsApp or its templates do not.
  if (!config.switchedOn || !config.startAt) return "closed"
  const r = await prisma.reservation.findUnique({ where: { id: reservationId }, include: { feedback: true } })
  if (!r) return "closed"
  // CONFIRMED too: nothing marks a direct booking as left unless staff do. Those are flagged for review.
  if (r.status !== "CHECKED_OUT" && r.status !== "CHECKED_IN" && r.status !== "CONFIRMED") return "closed"
  const left = checkoutTime(r.checkOut)
  if (r.status !== "CHECKED_OUT" && left > now) return "closed"
  if (left < config.startAt || now.getTime() - left.getTime() > PORTAL_WINDOW_MS) return "closed"
  // "submitted" still accepts more: the same eligibility applies to it.
  return r.feedback ? "submitted" : "open"
}

export type PortalResult = { ok: true; feedbackId: string } | { ok: false; status: 400 | 403; error: string }

const CLOSED = { ok: false as const, status: 403 as const, error: "Feedback is not open for this stay." }

export async function submitPortalFeedback(
  reservationId: string,
  body: unknown,
  now: Date = new Date(),
  sender: { verified: boolean } = { verified: false },
): Promise<PortalResult> {
  const parsed = portalFeedbackSchema.safeParse(body)
  if (!parsed.success) return { ok: false, status: 400, error: "Please write between 3 and 2000 characters." }
  const state = await portalState(reservationId, now)
  if (state === "closed") return CLOSED

  const { text } = parsed.data
  const rating = parsed.data.rating ?? null
  const later = async (): Promise<PortalResult> => {
    const existing = await prisma.feedback.findUnique({ where: { reservationId }, select: { id: true } })
    if (!existing) return CLOSED
    const kind = parsed.data.kind === "correction" ? "CORRECTION" : "ADDITION"
    await recordUpdate(existing.id, { source: "PORTAL", kind, text, rating, senderVerified: sender.verified }, now)
    return { ok: true, feedbackId: existing.id }
  }
  if (state === "submitted") return later()

  const r = await prisma.reservation.findUnique({ where: { id: reservationId }, include: { guest: true, unit: { include: { property: true } }, feedbackRequest: true } })
  if (!r) return CLOSED
  const reasons = await submissionReasons(text, r, now)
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
          text,
          rating,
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
    // Two first messages at once: the one that lost the race is kept as an update.
    if (isUniqueViolation(error)) return later()
    throw error
  }
}
