// Feedback from the guest portal (/stay/<id>). The booking id in the link is the only key, as for the rest of
// the portal. SERVER-ONLY.

import { z } from "zod"
import { prisma } from "@/lib/prisma"
import { feedbackConfig } from "./config"
import { DAY, checkoutTime } from "./rules"
import { isUniqueViolation, type Tx } from "./store"

export const portalFeedbackSchema = z.object({
  text: z.string().trim().min(3).max(2000),
  rating: z.number().int().min(1).max(5).nullish(),
})

export type PortalState = "open" | "submitted" | "closed"

const PORTAL_WINDOW_MS = 30 * DAY

export async function portalState(reservationId: string, now: Date = new Date()): Promise<PortalState> {
  const config = feedbackConfig()
  if (!config.enabled || !config.startAt) return "closed"
  const r = await prisma.reservation.findUnique({ where: { id: reservationId }, include: { feedback: true } })
  if (!r) return "closed"
  if (r.feedback) return "submitted"
  if (r.status !== "CHECKED_OUT" && r.status !== "CHECKED_IN") return "closed"
  const left = checkoutTime(r.checkOut)
  if (r.status === "CHECKED_IN" && left > now) return "closed"
  if (left < config.startAt || now.getTime() - left.getTime() > PORTAL_WINDOW_MS) return "closed"
  return "open"
}

export type PortalResult = { ok: true; feedbackId: string } | { ok: false; status: 400 | 409 | 403; error: string }

export async function submitPortalFeedback(reservationId: string, body: unknown, now: Date = new Date()): Promise<PortalResult> {
  const parsed = portalFeedbackSchema.safeParse(body)
  if (!parsed.success) return { ok: false, status: 400, error: "Please write between 3 and 2000 characters." }
  const state = await portalState(reservationId, now)
  if (state === "submitted") return { ok: false, status: 409, error: "We already have your feedback for this stay." }
  if (state === "closed") return { ok: false, status: 403, error: "Feedback is not open for this stay." }

  const r = await prisma.reservation.findUnique({ where: { id: reservationId }, include: { guest: true, feedbackRequest: true } })
  if (!r) return { ok: false, status: 403, error: "Feedback is not open for this stay." }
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
    return { ok: true, feedbackId }
  } catch (error) {
    if (isUniqueViolation(error)) return { ok: false, status: 409, error: "We already have your feedback for this stay." }
    throw error
  }
}

